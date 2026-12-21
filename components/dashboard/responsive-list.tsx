import type { ReactNode } from "react";

type RecordRow = {
  id: string;
  title: ReactNode;
  meta: ReactNode;
  cells: ReactNode[];
  actions?: ReactNode;
};

export function ResponsiveList({ columns, rows, actions = false }: {
  columns: { name: string; width?: string }[];
  rows: RecordRow[];
  actions?: boolean;
}) {
  return (
    <>
      <ul className="divide-y rounded-md border md:hidden">
        {rows.map((row) => (
          <li key={row.id} className="relative flex min-h-16 min-w-0 items-center gap-2 px-3 py-2.5">
            <div className="min-w-0 flex-1">
              <div className="truncate text-base font-medium">{row.title}</div>
              <div className="mt-0.5 truncate text-[13px] text-muted-foreground">{row.meta}</div>
            </div>
            {row.actions}
          </li>
        ))}
      </ul>
      <table className="hidden w-full table-fixed border-y text-sm md:table">
        <colgroup>
          {columns.map(({ name, width }) => <col key={name} style={width ? { width } : undefined} />)}
          {actions && <col className="w-14" />}
        </colgroup>
        <thead className="border-b text-left text-[13px] text-muted-foreground">
          <tr>
            {columns.map(({ name }) => <th scope="col" key={name} className="px-2 py-3 font-medium">{name}</th>)}
            {actions && <th scope="col"><span className="sr-only">Actions</span></th>}
          </tr>
        </thead>
        <tbody className="divide-y">
          {rows.map((row) => (
            <tr key={row.id} className="relative hover:bg-muted/40">
              {row.cells.map((cell, index) => <td key={columns[index].name} className="truncate px-2 py-2.5" title={typeof cell === "string" ? cell : undefined}>{cell}</td>)}
              {actions && <td className="px-1 text-right">{row.actions}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

