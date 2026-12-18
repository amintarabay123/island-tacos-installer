import { createHash, randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";

export const random = () => randomBytes(32).toString("base64url");
export const hash = (s: string) =>
  createHash("sha256").update(s).digest("base64url");
export const accessSeconds = 900;
const lifetime = 30 * 86400;
export type Flow = {
  client: string;
  challenge: string;
  state: string;
  owner: string;
  resource: string;
  nonce: string;
  binding: string;
};
type Grant = Pick<Flow, "client" | "owner" | "resource"> & { family: string };

// Small, dedicated credential store. Nothing here authenticates an app session.
export const schema = `CREATE TABLE IF NOT EXISTS claude_summary_auth (
  kind text NOT NULL, digest text NOT NULL, data jsonb NOT NULL,
  expires_at timestamptz NOT NULL, PRIMARY KEY(kind,digest)
)`;
export class Store {
  private db: Pool;
  constructor(db: Pool) {
    this.db = db;
  }
  private ready?: Promise<unknown>;
  async init() {
    this.ready ??= this.db.query(schema).catch((e) => {
      this.ready = undefined;
      throw e;
    });
    await this.ready;
  }
  // Serialize grant transitions including revocation across autoscale instances.
  async write<T>(fn: (tx: Records) => Promise<T>): Promise<T> {
    await this.init();
    const c = await this.db.connect();
    try {
      await c.query("BEGIN");
      await c.query(
        "SELECT pg_advisory_xact_lock(hashtext('claude_summary_auth'))",
      );
      await c.query(
        "DELETE FROM claude_summary_auth WHERE expires_at <= clock_timestamp()",
      );
      const result = await fn(new Records(c));
      await c.query("COMMIT");
      return result;
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  }
  async allowed(token: string, owner: string, resource: string) {
    if (!owner || !/^mcp_a_[\w-]{43}$/.test(token)) return false;
    await this.init();
    const result = await this.db.query(
      `SELECT 1 FROM claude_summary_auth WHERE kind='access' AND digest=$1
      AND data->>'owner'=$2 AND data->>'resource'=$3 AND expires_at>clock_timestamp()`,
      [hash(token), owner, resource],
    );
    return result.rowCount === 1;
  }
  revoke() {
    return this.write((tx) => tx.revoke());
  }
}

class Records {
  private c: PoolClient;
  constructor(c: PoolClient) {
    this.c = c;
  }
  async get<T>(kind: string, key: string): Promise<T | undefined> {
    const result = await this.c.query(
      "SELECT data FROM claude_summary_auth WHERE kind=$1 AND digest=$2 AND expires_at>clock_timestamp()",
      [kind, hash(key)],
    );
    return result.rows[0]?.data;
  }
  async put(kind: string, key: string, data: object, seconds: number) {
    await this.c.query(
      `INSERT INTO claude_summary_auth VALUES ($1,$2,$3,clock_timestamp()+$4*interval '1 second')`,
      [kind, hash(key), JSON.stringify(data), seconds],
    );
  }
  async remove(kind: string, key: string) {
    await this.c.query(
      "DELETE FROM claude_summary_auth WHERE kind=$1 AND digest=$2",
      [kind, hash(key)],
    );
  }
  async limit(key: string, max: number) {
    const r = await this.c.query(
      `INSERT INTO claude_summary_auth VALUES ('limit',$1,'1',clock_timestamp()+interval '10 minutes')
      ON CONFLICT(kind,digest) DO UPDATE SET data=to_jsonb((claude_summary_auth.data::int)+1)
      RETURNING data`,
      [hash(key)],
    );
    return r.rows[0].data <= max;
  }
  async revoke() {
    await this.c.query(
      "DELETE FROM claude_summary_auth WHERE kind NOT IN ('client','limit')",
    );
  }
  async issue({ client, owner, resource, family }: Grant) {
    const grant = { client, owner, resource, family };
    const access_token = "mcp_a_" + random(),
      refresh_token = "mcp_r_" + random();
    await this.put("access", access_token, grant, accessSeconds);
    await this.put("refresh", refresh_token, grant, lifetime);
    return {
      token_type: "Bearer",
      access_token,
      refresh_token,
      expires_in: accessSeconds,
      scope: "summary:read",
    };
  }
  async rotate(token: string, client: string, owner: string, resource: string) {
    const grant = await this.get<Grant>("refresh", token);
    if (
      !grant ||
      grant.client !== client ||
      grant.owner !== owner ||
      grant.resource !== resource
    )
      return;
    const r = await this.c.query(
      `UPDATE claude_summary_auth SET kind='spent' WHERE kind='refresh' AND digest=$1`,
      [hash(token)],
    );
    if (!r.rowCount) return;
    await this.c.query(
      `DELETE FROM claude_summary_auth WHERE kind='access' AND data->>'family'=$1`,
      [grant.family],
    );
    return this.issue(grant);
  }
  async invalidateReplay(token: string, client: string) {
    const old = await this.get<Grant>("spent", token);
    if (old?.client === client)
      await this.c.query(
        `DELETE FROM claude_summary_auth WHERE data->>'family'=$1`,
        [old.family],
      );
  }
}
