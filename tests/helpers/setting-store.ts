/** Setting's compare-and-swap semantics, used by resumable worker tests. */
export function settingStore() {
  const values = new Map<string, string>()
  return {
    values,
    createMany: async ({ data }: any) => {
      let count = 0
      for (const row of data) if (!values.has(row.key)) { values.set(row.key, row.value); count++ }
      return { count }
    },
    findUnique: async ({ where }: any) => values.has(where.key) ? { key: where.key, value: values.get(where.key)! } : null,
    upsert: async ({ where, create, update }: any) => {
      if (!values.has(where.key)) values.set(where.key, create.value)
      else if (update.value !== undefined) values.set(where.key, update.value)
      return { key: where.key, value: values.get(where.key)! }
    },
    updateMany: async ({ where, data }: any) => {
      if (!values.has(where.key) || values.get(where.key) !== where.value) return { count: 0 }
      values.set(where.key, data.value)
      return { count: 1 }
    },
  }
}
