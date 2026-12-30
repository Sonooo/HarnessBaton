import { DatabaseSync } from "node:sqlite";
import { mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { ensure, hash, now, type RecordSet, type Event } from "./model.js";
import { snapshot } from "./git.js";
import { seal, pack } from "./bundle.js";
export class Store {
  db: DatabaseSync;
  constructor(
    public root: string,
    init = false,
  ) {
    const dir = join(
      process.env.HARNESSBATON_HOME || join(homedir(), ".harnessbaton"),
      hash(root),
    );
    const file = join(dir, "sessions.sqlite");
    ensure(
      init || existsSync(file),
      "Run agent-session init in this Git project first",
    );
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(file);
    this.db.exec(
      "PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS managed(target TEXT PRIMARY KEY); CREATE TABLE IF NOT EXISTS points(id TEXT PRIMARY KEY, sid TEXT, meta TEXT, state TEXT, refs TEXT, imported INTEGER); CREATE TABLE IF NOT EXISTS logs(sid TEXT, seq INTEGER, body TEXT, PRIMARY KEY(sid,seq)); CREATE TABLE IF NOT EXISTS blobs(hash TEXT PRIMARY KEY, data BLOB); PRAGMA user_version=1;",
    );
  }
  list() {
    return this.db
      .prepare("SELECT id,sid,meta,imported FROM points ORDER BY rowid DESC")
      .all()
      .map((x) => ({
        ...JSON.parse(String(x.meta)),
        local: x.sid,
        imported: Boolean(x.imported),
        checksums: undefined,
      }));
  }
  get(id?: string): RecordSet {
    const row = id
      ? this.db.prepare("SELECT * FROM points WHERE id=?").get(id)
      : this.db
          .prepare("SELECT * FROM points ORDER BY rowid DESC LIMIT 1")
          .get();
    ensure(row, "No matching checkpoint");
    const meta = JSON.parse(String(row.meta));
    const events = this.db
      .prepare("SELECT body FROM logs WHERE sid=? ORDER BY seq LIMIT ?")
      .all(row.sid, meta.events)
      .map((e) => JSON.parse(String(e.body)));
    const files = Object.fromEntries(
      Object.entries(JSON.parse(String(row.refs))).map(([k, h]) => {
        const b = Buffer.from(
          (this.db
            .prepare("SELECT data FROM blobs WHERE hash=?")
            .get(String(h))!.data as Uint8Array) ?? new Uint8Array(),
        );
        ensure(hash(b) === h, "Corrupt snapshot");
        return [k, b];
      }),
    );
    const r = { meta, state: JSON.parse(String(row.state)), events, files };
    const original = JSON.stringify(meta.checksums);
    ensure(
      JSON.stringify(seal(r).meta.checksums) === original,
      "Damaged checkpoint",
    );
    return r;
  }
  transaction<T>(work: () => T) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = work();
      this.db.exec("COMMIT");
      return value;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }
  private insert(r: RecordSet, sid: string, offset: number, imported = false) {
    pack(r);
    const refs: Record<string, string> = {};
    for (const [k, b] of Object.entries(r.files)) {
      const h = hash(b);
      refs[k] = h;
      this.db
        .prepare(
          "INSERT OR IGNORE INTO blobs VALUES (?,coalesce(?,zeroblob(0)))",
        )
        .run(h, b);
    }
    const add = this.db.prepare("INSERT INTO logs VALUES (?,?,?)");
    r.events
      .slice(offset)
      .forEach((e, i) => add.run(sid, offset + i, JSON.stringify(e)));
    this.db
      .prepare("INSERT INTO points VALUES (?,?,?,?,?,?)")
      .run(
        r.meta.id,
        sid,
        JSON.stringify(r.meta),
        JSON.stringify(r.state),
        JSON.stringify(refs),
        Number(imported),
      );
    return r.meta.id;
  }
  import(r: RecordSet) {
    return this.transaction(() => this.insert(r, randomUUID(), 0, true));
  }
  save(batch: Event[], include: string[] = [], binary = false, fresh = false) {
    return this.transaction(() => {
      const last = fresh ? undefined : this.list()[0];
      const prior = last ? this.get(last.id) : undefined;
      const events = [...(prior?.events || []), ...batch];
      ensure(events.length <= 10000, "Start a new session with --new");
      const sid = last?.local ?? randomUUID();
      const snap = snapshot(this.root, include, binary);
      const r = seal({
        ...snap,
        events,
        meta: {
          format: "harnessbaton/1",
          requires: "git-binary-patch/1",
          id: randomUUID(),
          session: sid,
          parent: prior?.meta.id ?? null,
          created: now(),
          incomplete: batch.at(-1)?.kind !== "stop",
          events: events.length,
          checksums: {},
        },
      });
      return this.insert(r, sid, prior?.events.length ?? 0);
    });
  }
  delete(sid: string) {
    return this.transaction(() => {
      const n = this.db
        .prepare("DELETE FROM points WHERE sid=?")
        .run(sid).changes;
      ensure(n, "Unknown local session");
      this.db.prepare("DELETE FROM logs WHERE sid=?").run(sid);
      this.db.exec(
        "DELETE FROM blobs WHERE hash NOT IN (SELECT value FROM points,json_each(points.refs))",
      );
      return n;
    });
  }
}
