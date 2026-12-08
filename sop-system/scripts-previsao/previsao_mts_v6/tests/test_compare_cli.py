import subprocess
import sys


def test_compare_holdout_nao_exige_v6_json():
    proc = subprocess.run(
        [
            sys.executable,
            "-m",
            "previsao_mts_v6.compare",
            "--holdout",
            "2025-11",
        ],
        capture_output=True,
        text=True,
        cwd=str(__import__("pathlib").Path(__file__).resolve().parents[2]),
    )
    assert proc.returncode == 2
    assert "vendas" in proc.stderr.lower() or "vendas" in proc.stdout.lower()
    assert "required" not in (proc.stderr + proc.stdout).lower() or "v6-json" not in proc.stderr.lower()