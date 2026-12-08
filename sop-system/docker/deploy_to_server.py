"""
Empacota sop-system + script Python e sobe em /opt/sites_dev/snop no Docker host.
Uso (na pasta sop-system):
  set SNOP_SSH_PASS=...
  python docker/deploy_to_server.py

Se SNOP_SSH_PASS não estiver definido, usa SSH agent/chaves locais.
"""
from __future__ import annotations

import os
import posixpath
import sys
import tarfile
import hashlib
import time
from pathlib import Path

import paramiko

from env_merge import managed_docker_env, merge_env, parse_assignments

HOST = os.environ.get("SNOP_SSH_HOST", "192.168.1.82")
USER = os.environ.get("SNOP_SSH_USER", "pedro-levorato")
PASSWORD = os.environ.get("SNOP_SSH_PASS") or os.environ.get("SNOP_DOCKER_PASS")
REMOTE_DIR = os.environ.get("SNOP_REMOTE_DIR", "/opt/sites_dev/snop")
APP_PORT = os.environ.get("SNOP_APP_PORT", "3042")

ROOT = Path(__file__).resolve().parents[1]  # sop-system
REPO = ROOT.parent
# Preferir o script canônico do sop-system; fallback para pasta histórica do repo.
SCRIPT_SRC_CANDIDATES = [
    ROOT / "scripts-previsao",
    REPO / "3. Script Python Previsão Demanda",
]
SCRIPT_SRC = next((p for p in SCRIPT_SRC_CANDIDATES if (p / "previsao_demanda_final_v5_2_COMPLETO.py").exists()), SCRIPT_SRC_CANDIDATES[0])
SCRIPT_NAME = "previsao_demanda_final_v5_2_COMPLETO.py"
HELPER_NAME = "previsao_meses.py"

EXCLUDE_DIRS = {
    "node_modules",
    ".venv-previsao",
    ".previsao-python-jobs",
    "dist",
    ".git",
    "coverage",
    "__pycache__",
    ".cursor",
    "canvases",
}
EXCLUDE_SUFFIXES = {".log", ".zip", ".bak", ".pyc"}
EXCLUDE_FILES = {".env", ".env.local", ".env.development", ".env.production"}


def should_exclude(path: Path) -> bool:
    parts = set(path.parts)
    if parts & EXCLUDE_DIRS:
        return True
    if path.name in EXCLUDE_FILES:
        return True
    if path.suffix.lower() in EXCLUDE_SUFFIXES:
        return True
    if path.name.startswith("OneDrive"):
        return True
    if path.name.startswith("_probe") or path.name.startswith("_fetch"):
        return True
    return False


def make_tarball(dest) -> None:
    """dest: caminho (Path/str) ou objeto binario gravavel (stream para o servidor)."""
    import os

    script_dst_name = "3. Script Python Previsão Demanda"
    count = 0
    tar_ctx = (
        tarfile.open(dest, "w:gz")
        if isinstance(dest, (str, Path))
        else tarfile.open(fileobj=dest, mode="w|gz")
    )
    with tar_ctx as tar:
        for dirpath, dirnames, filenames in os.walk(ROOT):
            # Não entrar em pastas pesadas
            dirnames[:] = [d for d in dirnames if d not in EXCLUDE_DIRS and not d.startswith(".")]
            # Mantém .env.example / docker; remove só dirs de cache
            rel_dir = Path(dirpath).relative_to(ROOT)
            if any(p in EXCLUDE_DIRS for p in rel_dir.parts):
                dirnames[:] = []
                continue
            for name in filenames:
                path = Path(dirpath) / name
                rel = path.relative_to(ROOT)
                if should_exclude(rel):
                    continue
                tar.add(path, arcname=rel.as_posix())
                count += 1
                if count % 200 == 0:
                    print(f"  packed {count} files...", flush=True)

        script_file = SCRIPT_SRC / SCRIPT_NAME
        if not script_file.exists():
            raise FileNotFoundError(f"Script Python não encontrado: {script_file}")
        helper_file = SCRIPT_SRC / HELPER_NAME
        # Pasta ASCII no contexto Docker (evita problema de encoding no Linux)
        tar.add(script_file, arcname=f"scripts-previsao/{SCRIPT_NAME}")
        # Mantém também o path esperado em runtime pelo backend
        tar.add(script_file, arcname=f"{script_dst_name}/{SCRIPT_NAME}")
        count += 2
        if helper_file.exists():
            tar.add(helper_file, arcname=f"scripts-previsao/{HELPER_NAME}")
            tar.add(helper_file, arcname=f"{script_dst_name}/{HELPER_NAME}")
            count += 2
            print(f"  packed {HELPER_NAME} helper from {SCRIPT_SRC}", flush=True)
        else:
            print(f"  WARN: helper {HELPER_NAME} nao encontrado: {helper_file}", flush=True)

        # Cadastros mestres (CSVs) — pasta ASCII no container
        dados_src = REPO / "dados sistema"
        if dados_src.is_dir():
            for path in dados_src.rglob("*"):
                if not path.is_file():
                    continue
                if path.suffix.lower() not in {".csv", ".txt", ".md"}:
                    continue
                rel = path.relative_to(dados_src).as_posix()
                tar.add(path, arcname=f"dados-sistema/{rel}")
                count += 1
            print(f"  packed dados-sistema from {dados_src}", flush=True)
        else:
            print(f"  WARN: pasta dados sistema nao encontrada: {dados_src}", flush=True)

        # Baseline homologado das bases estatísticas. O runtime usa estes arquivos
        # para preservar 100% do histórico e acrescenta meses novos vindos do ERP.
        baseline_dir = (
            REPO
            / "OneDrive_2026-07-30"
            / "1-Módulo Previsão Demanda"
            / "1.1 arquivos"
        )
        for name in ("1-BasedeDadosVendas.xlsx", "1-BasedeDadosClientes.xlsx"):
            baseline = baseline_dir / name
            if not baseline.is_file():
                raise FileNotFoundError(f"Baseline homologado não encontrado: {baseline}")
            tar.add(baseline, arcname=f"dados-sistema/{name}")
            count += 1

        print(f"  packed {count} files total (incl. script Python + seed)", flush=True)


REMOTE_BACKUP_DIR = os.environ.get("SNOP_REMOTE_BACKUP_DIR", "/opt/sites_dev/snop-backups")


class _HashingWriter:
    """Encaminha bytes para o canal SSH contando tamanho e sha256 (sem arquivo local)."""

    def __init__(self, sink) -> None:
        self.sink = sink
        self.size = 0
        self.sha = hashlib.sha256()

    def write(self, data) -> int:
        self.sink.write(data)
        self.size += len(data)
        self.sha.update(data)
        return len(data)

    def flush(self) -> None:
        pass


def stream_tarball_to_server(client: paramiko.SSHClient, remote_tgz: str) -> None:
    """Monta o .tgz em stream e envia direto pelo SSH. Nada e gravado no PC."""
    stdin, stdout, stderr = client.exec_command(
        f"mkdir -p {posixpath.dirname(remote_tgz)} && cat > {remote_tgz}", timeout=1800
    )
    writer = _HashingWriter(stdin)
    make_tarball(writer)  # type: ignore[arg-type]
    stdin.channel.shutdown_write()
    stdout.read()
    err = stderr.read().decode("utf-8", errors="replace").strip()
    code = stdout.channel.recv_exit_status()
    if code != 0:
        raise RuntimeError(f"Falha ao enviar o pacote para o servidor ({code}): {err}")
    _, out, _ = client.exec_command(f"stat -c %s {remote_tgz} && sha256sum {remote_tgz}")
    parts = out.read().decode().split()
    remote_size = int(parts[0]) if parts else -1
    remote_sha = parts[1] if len(parts) > 1 else ""
    local_sha = writer.sha.hexdigest()
    print(f"Archive size: {writer.size / (1024 * 1024):.1f} MB (stream, sem arquivo local)")
    if remote_size != writer.size or remote_sha != local_sha:
        raise RuntimeError(
            f"Pacote corrompido na transferencia: local {writer.size} B / {local_sha[:12]}, "
            f"servidor {remote_size} B / {remote_sha[:12]}"
        )
    print(f"sha256 conferido no servidor: {local_sha[:16]}...")


def ssh_connect() -> paramiko.SSHClient:
    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    key_filename = os.environ.get("SNOP_SSH_KEY")
    connect_options: dict[str, object] = {
        "hostname": HOST,
        "username": USER,
        "timeout": 30,
        "allow_agent": True,
        "look_for_keys": True,
    }
    if PASSWORD:
        connect_options["password"] = PASSWORD
    if key_filename:
        connect_options["key_filename"] = key_filename
    try:
        client.connect(**connect_options)
    except (paramiko.AuthenticationException, paramiko.SSHException) as error:
        raise SystemExit(
            "Falha de autenticação SSH. Defina SNOP_SSH_PASS, SNOP_DOCKER_PASS "
            "ou SNOP_SSH_KEY com uma chave autorizada."
        ) from error
    return client


def _safe_print(text: str) -> None:
    try:
        print(text)
    except UnicodeEncodeError:
        enc = getattr(sys.stdout, "encoding", None) or "utf-8"
        print(text.encode(enc, errors="replace").decode(enc, errors="replace"))


def run(client: paramiko.SSHClient, cmd: str, check: bool = True) -> str:
    _safe_print(f"$ {cmd}")
    stdin, stdout, stderr = client.exec_command(cmd, get_pty=True)
    out = stdout.read().decode("utf-8", errors="replace")
    err = stderr.read().decode("utf-8", errors="replace")
    code = stdout.channel.recv_exit_status()
    text = (out + err).strip()
    if text:
        _safe_print(text)
    if check and code != 0:
        raise RuntimeError(f"Command failed ({code}): {cmd}\n{text}")
    return text


def sftp_put(client: paramiko.SSHClient, local: Path, remote: str) -> None:
    sftp = client.open_sftp()
    try:
        print(f"Upload {local} -> {remote}")
        sftp.put(str(local), remote)
    finally:
        sftp.close()


def read_remote_text(client: paramiko.SSHClient, remote: str) -> str:
    sftp = client.open_sftp()
    try:
        try:
            with sftp.open(remote, "r") as fh:
                data = fh.read()
        except FileNotFoundError:
            return ""
        except OSError as exc:
            if getattr(exc, "errno", None) == 2:
                return ""
            raise
    finally:
        sftp.close()
    if isinstance(data, bytes):
        return data.decode("utf-8", errors="replace")
    return str(data)


def write_remote_text(client: paramiko.SSHClient, remote: str, text: str) -> None:
    sftp = client.open_sftp()
    try:
        with sftp.open(remote, "w") as fh:
            fh.write(text.encode("utf-8"))
    finally:
        sftp.close()


def erp_local() -> dict[str, str]:
    path = ROOT / ".env"
    if not path.is_file():
        return {}
    return {
        key: value
        for key, value in parse_assignments(path.read_text(encoding="utf-8", errors="replace")).items()
        if key.startswith("ERP_")
    }


def main() -> None:
    # stdout sem buffer (útil no Windows/PowerShell)
    try:
        sys.stdout.reconfigure(line_buffering=True)  # type: ignore[attr-defined]
    except Exception:
        pass

    client = ssh_connect()
    remote_tgz = posixpath.join(REMOTE_BACKUP_DIR, "deploy_artifacts", "snop-deploy.tgz")
    try:
        run(client, f"mkdir -p {REMOTE_DIR}")
        print("Packing source and streaming to server...", flush=True)
        stream_tarball_to_server(client, remote_tgz)
        remote_env_path = posixpath.join(REMOTE_DIR, ".env")
        # Lê antes do tar: o pacote não leva .env, mas a mescla parte do arquivo
        # que já está no servidor (PIPEDRIVE_* e demais segredos).
        remote_env = read_remote_text(client, remote_env_path)

        # Extrai por cima (preserva .env se já existir)
        run(
            client,
            f"cd {REMOTE_DIR} && tar -xzf {remote_tgz} && rm -f {remote_tgz}",
        )

        # Mescla o .env remoto: atualiza só as chaves do Docker e preserva
        # PIPEDRIVE_*, ERP_* e qualquer outra chave que não está no arquivo local.
        # Os valores não entram no comando SSH nem no log.
        merged_env, env_stats = merge_env(remote_env, managed_docker_env(APP_PORT), erp_local())
        write_remote_text(client, remote_env_path, merged_env)
        run(client, f"chmod 600 {remote_env_path}")
        print(
            ".env mesclado: "
            f"{env_stats.updated} atualizada(s), "
            f"{env_stats.preserved} preservada(s), "
            f"{env_stats.added} acrescentada(s), "
            f"recreate={'sim' if env_stats.changed else 'nao'}"
        )

        # Garantir CRLF->LF no entrypoint
        run(
            client,
            f"sed -i 's/\\r$//' {REMOTE_DIR}/docker/entrypoint.sh && chmod +x {REMOTE_DIR}/docker/entrypoint.sh",
        )

        print("Building and starting containers (this can take several minutes)...")
        recreate = " --force-recreate" if env_stats.changed else ""
        run(
            client,
            f"cd {REMOTE_DIR} && docker compose up -d --build{recreate}",
        )

        # Espera health
        for i in range(40):
            time.sleep(5)
            status = run(
                client,
                "docker inspect --format='{{.State.Health.Status}}' snop-app 2>/dev/null || echo starting",
                check=False,
            ).strip()
            print(f"health[{i}]: {status}")
            if status == "healthy":
                break
            if status == "unhealthy":
                run(client, "docker compose -f {}/docker-compose.yml logs --tail=80 app".format(REMOTE_DIR), check=False)
                break

        run(client, "docker ps --filter name=snop --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}'")
        print(f"\nOK -> http://{HOST}:{APP_PORT}/")
        print(f"Pasta no servidor: {REMOTE_DIR}")
        print("Nginx Proxy Manager -> Forward to {}:{}".format(HOST, APP_PORT))
    finally:
        run(client, f"rm -f {remote_tgz}", check=False)
        client.close()


if __name__ == "__main__":
    main()
