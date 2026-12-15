/**
 * Colunas fixas da grade.
 * Abaixo de 768px só o código fica grudado, em 90px, para sobrar cerca de 2/3 da tela aos meses.
 * De 768px para cima o desktop permanece como está.
 */
export const gradeCodigo =
  "sticky left-0 z-30 w-[90px] min-w-[90px] max-w-[90px] align-top shadow-[2px_0_0_0_hsl(var(--border))] md:w-[7.5rem] md:min-w-[7.5rem] md:max-w-[7.5rem]";

export const gradeDescricao =
  "max-md:w-0 max-md:min-w-0 max-md:max-w-0 max-md:overflow-hidden max-md:border-0 max-md:p-0 md:sticky md:left-[7.5rem] md:z-30 md:w-[20rem] md:min-w-[20rem] md:max-w-[20rem] md:whitespace-normal md:break-words md:align-top md:shadow-[2px_0_0_0_hsl(var(--border))]";

export const gradeAno =
  "w-[7rem] min-w-[7rem] align-top text-right md:sticky md:left-[27.5rem] md:z-30 md:shadow-[2px_0_0_0_hsl(var(--border))]";

export const gradeDescricaoTexto = "hidden md:block";

export const gradeDescricaoMobile =
  "mt-0.5 block max-w-[78px] truncate text-[10px] font-normal leading-tight text-muted-foreground md:hidden";
