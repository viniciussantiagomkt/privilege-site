import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";

// Local PostgreSQL semantics only: no HTTP, real JWTs, or provider calls.
test("restricted UPDATE hides an existing readable object from a locking write probe", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role fixture_actor nosuperuser;
      create table objects(id int primary key, bucket_id text, name text);
      insert into objects values
        (1,'crm-property-images','synthetic/source.webp'),
        (2,'crm-marketing','synthetic/source.webp'),
        (3,'unrelated-bucket','synthetic/source.webp');
      grant select,update on objects to fixture_actor;
      alter table objects enable row level security;
      create policy readable on objects for select to fixture_actor using(true);
      create policy writable on objects for update to fixture_actor using(true) with check(true);
      create policy preview_no_media_update on objects as restrictive for update to fixture_actor
        using(bucket_id <> all(array['crm-property-images','crm-marketing']))
        with check(bucket_id <> all(array['crm-property-images','crm-marketing']));
    `);
    await db.exec("begin; set local role fixture_actor;");
    assert.equal((await db.query("select id from objects")).rows.length, 3);
    // Mirrors Storage 1.100.1 updateObject's target/updated CTE, not its HTTP server.
    const probe = bucket => db.query(`
      with target as (
        select 1 from objects where bucket_id=$1 and name=$2 for update
      ), updated as (
        update objects set name=$3 where bucket_id=$1 and name=$2 returning *
      )
      select (select count(*)::int from target) as selected_count, updated.*
      from (select 1) as one left join updated on true
    `, [bucket, "synthetic/source.webp", "synthetic/destination.webp"]);
    for (const bucket of ["crm-property-images", "crm-marketing"]) {
      const [row] = (await probe(bucket)).rows;
      assert.equal(row.selected_count, 0);
      assert.equal(row.id, null);
      assert.equal((await db.query("select id from objects where bucket_id=$1 and name=$2", [bucket, "synthetic/source.webp"])).rows.length, 1);
      // These are precisely the branch inputs for NoSuchKey in the tagged source.
    }
    const [control] = (await probe("unrelated-bucket")).rows;
    assert.equal(control.id, 3);
    assert.equal(control.name, "synthetic/destination.webp");
    await db.exec("rollback");
    assert.equal((await db.query("select id from objects where name='synthetic/source.webp'")).rows.length, 3);
  } finally {
    await db.close();
  }
});
