type CaseRow={id:string}
export type DirectorHistory<T extends CaseRow>={rows:T[]|null;nextCursor:string|null}

export function updateDirectorHistory<T extends CaseRow>(
  previous:DirectorHistory<T>,
  received:DirectorHistory<T>|null,
  older:boolean,
):DirectorHistory<T> {
  if (!received) return older ? previous : {rows:null,nextCursor:null}
  const rows:T[]=[]
  const seen=new Set<string>()
  for (const row of [...(older ? previous.rows ?? [] : []),...(received.rows ?? [])]) {
    if (seen.has(row.id)) continue
    seen.add(row.id)
    rows.push(row)
  }
  return {rows,nextCursor:received.nextCursor}
}
