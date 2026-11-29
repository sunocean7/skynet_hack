import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";

/** Exercise the shipped migrations, uniqueness constraints and transactional batches on real SQLite. */
export function createApiTestDb(): D1Database {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys=ON");
  const migrations = fileURLToPath(new URL("../migrations/", import.meta.url));
  for (const name of readdirSync(migrations)
    .filter((n) => n.endsWith(".sql"))
    .sort()) {
    sqlite.exec(
      readFileSync(new URL("../migrations/" + name, import.meta.url), "utf8"),
    );
  }
  class Statement {
    sql: string;
    params: SQLInputValue[];
    constructor(sql: string, params: SQLInputValue[] = []) {
      this.sql = sql;
      this.params = params;
    }
    bind(...params: SQLInputValue[]) {
      return new Statement(this.sql, params);
    }
    async first(column?: string) {
      const row = sqlite.prepare(this.sql).get(...this.params);
      return row ? (column ? row[column] : row) : null;
    }
    async all() {
      return {
        results: sqlite.prepare(this.sql).all(...this.params),
        success: true,
      };
    }
    execute() {
      const res = sqlite.prepare(this.sql).run(...this.params);
      return {
        results: [],
        success: true,
        meta: { changes: Number(res.changes) },
      };
    }
    async run() {
      return this.execute();
    }
  }
  return {
    prepare: (sql: string) => new Statement(sql),
    async batch(statements: Statement[]) {
      sqlite.exec("BEGIN");
      try {
        const results = statements.map((s) => s.execute());
        sqlite.exec("COMMIT");
        return results;
      } catch (e) {
        sqlite.exec("ROLLBACK");
        throw e;
      }
    },
  } as unknown as D1Database;
}
