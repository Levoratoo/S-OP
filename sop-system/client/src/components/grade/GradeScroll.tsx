import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Rolagem horizontal em cima e embaixo da tabela.
 * A de baixo é a barra do próprio quadro (max-height), então fica na área visível.
 * A de cima repete a mesma largura e os dois lados andam juntos.
 */
export function GradeScroll({ children, className }: { children: ReactNode; className?: string }) {
  const topoRef = useRef<HTMLDivElement>(null);
  const corpoRef = useRef<HTMLDivElement>(null);
  const origem = useRef<"topo" | "corpo" | null>(null);
  const [largura, setLargura] = useState(0);
  const [precisa, setPrecisa] = useState(false);

  useLayoutEffect(() => {
    const corpo = corpoRef.current;
    if (!corpo) return;
    const medir = () => {
      const tabela = corpo.querySelector("table");
      const larguraTabela = tabela?.scrollWidth ?? corpo.scrollWidth;
      setLargura(larguraTabela);
      setPrecisa(larguraTabela > corpo.clientWidth + 1);
    };
    medir();
    const observador = new ResizeObserver(medir);
    observador.observe(corpo);
    const tabela = corpo.querySelector("table");
    if (tabela) observador.observe(tabela);
    window.addEventListener("resize", medir);
    return () => {
      observador.disconnect();
      window.removeEventListener("resize", medir);
    };
  }, [children]);

  const sincronizar = (de: "topo" | "corpo") => {
    if (origem.current && origem.current !== de) return;
    const topo = topoRef.current;
    const corpo = corpoRef.current;
    if (!topo || !corpo) return;
    const fonte = de === "topo" ? topo : corpo;
    const destino = de === "topo" ? corpo : topo;
    if (destino.scrollLeft === fonte.scrollLeft) return;
    origem.current = de;
    destino.scrollLeft = fonte.scrollLeft;
    requestAnimationFrame(() => {
      if (origem.current === de) origem.current = null;
    });
  };

  return (
    <div className="min-w-0 max-w-full">
      <div
        ref={topoRef}
        aria-hidden
        onScroll={() => sincronizar("topo")}
        className={cn(
          "h-3.5 overflow-x-scroll overflow-y-hidden [scrollbar-width:thin]",
          precisa ? "block" : "hidden"
        )}
      >
        <div style={{ width: largura, height: 1 }} />
      </div>
      <div
        ref={corpoRef}
        onScroll={() => sincronizar("corpo")}
        className={cn(
          "max-h-[min(70vh,calc(100dvh-12rem))] overflow-auto rounded-md border [scrollbar-width:thin]",
          className
        )}
      >
        {children}
      </div>
    </div>
  );
}
