import { bundlingDb, getBundlingDriver } from "./bundlingClient.js";
import { makePortableHelpers } from "./portable.js";

const helpers = makePortableHelpers({ db: bundlingDb, driver: getBundlingDriver });

// Unprefixed — see `systemPortable.ts`'s doc comment for why: most call sites in this app are
// bundling-side, so these keep the plain names `insertReturning`/`updateReturning`/etc.
export const insertReturning = helpers.insertReturning;
export const updateReturning = helpers.updateReturning;
export const deleteAndCheck = helpers.deleteAndCheck;
export const upsertReturning = helpers.upsertReturning;
