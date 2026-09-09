import { systemDb, getSystemDriver } from "./systemClient.js";
import { makePortableHelpers } from "./portable.js";

const helpers = makePortableHelpers({ db: systemDb, driver: getSystemDriver });

// Prefixed (not plain `insertReturning`/etc.) because `@beacon/db` also re-exports the Bundling DB
// versions of these same four helpers under the unprefixed names (most call sites in this app are
// bundling-side — apps, releases, devices — so those keep the shorter names; the System DB side —
// auth, orgs, the credential vault — is the minority, so it takes the prefix).
export const systemInsertReturning = helpers.insertReturning;
export const systemUpdateReturning = helpers.updateReturning;
export const systemDeleteAndCheck = helpers.deleteAndCheck;
export const systemUpsertReturning = helpers.upsertReturning;
