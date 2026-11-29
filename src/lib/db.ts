import postgres from "postgres";

declare global {
  // eslint-disable-next-line no-var
  var __attSql: ReturnType<typeof postgres> | undefined;
}

function create() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  return postgres(url, {
    max: Number(process.env.DATABASE_POOL_MAX ?? 10),
    idle_timeout: 30,
    // Postgres notices ("already exists, skipping") would break the one-JSON-object-per-line output.
    onnotice: (n) => {
      if (process.env.LOG_LEVEL?.toLowerCase() === "debug")
        process.stdout.write(JSON.stringify({ ts: new Date().toISOString(), level: "debug", msg: "postgres notice", data: { code: n.code, notice: String(n.message).slice(0, 200) } }) + "\n");
    },
    transform: { undefined: null },
    types: {
      // numeric -> number (estimates are small decimals)
      numeric: { to: 1700, from: [1700], serialize: (v: unknown) => String(v), parse: (v: string) => Number(v) },
    },
  });
}

export const sql: ReturnType<typeof postgres> = new Proxy(function () {} as unknown as ReturnType<typeof postgres>, {
  get(_t, prop) {
    if (!globalThis.__attSql) globalThis.__attSql = create();
    const target = globalThis.__attSql as unknown as Record<string | symbol, unknown>;
    const v = target[prop];
    return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(globalThis.__attSql) : v;
  },
  apply(_t, _this, args) {
    if (!globalThis.__attSql) globalThis.__attSql = create();
    return (globalThis.__attSql as unknown as (...a: unknown[]) => unknown)(...args);
  },
});
