/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as archiveSchedule from "../archiveSchedule.js";
import type * as catalog from "../catalog.js";
import type * as catalogSeed from "../catalogSeed.js";
import type * as config from "../config.js";
import type * as crons from "../crons.js";
import type * as dashboard from "../dashboard.js";
import type * as http from "../http.js";
import type * as lib_legacyLiveSchema from "../lib/legacyLiveSchema.js";
import type * as lib_liveArchive from "../lib/liveArchive.js";
import type * as lib_liveConnection from "../lib/liveConnection.js";
import type * as lib_liveIngest from "../lib/liveIngest.js";
import type * as lib_liveTimeline from "../lib/liveTimeline.js";
import type * as lib_liveUser from "../lib/liveUser.js";
import type * as lib_overlay from "../lib/overlay.js";
import type * as lib_products from "../lib/products.js";
import type * as lib_requireUser from "../lib/requireUser.js";
import type * as lib_tiktokQr from "../lib/tiktokQr.js";
import type * as lib_tiktools from "../lib/tiktools.js";
import type * as lineup from "../lineup.js";
import type * as liveArchive from "../liveArchive.js";
import type * as liveArchiveBackfill from "../liveArchiveBackfill.js";
import type * as liveArchiveData from "../liveArchiveData.js";
import type * as liveEventsRetention from "../liveEventsRetention.js";
import type * as liveFeed from "../liveFeed.js";
import type * as liveIngest from "../liveIngest.js";
import type * as liveIngestWrites from "../liveIngestWrites.js";
import type * as liveRuntimeBackfill from "../liveRuntimeBackfill.js";
import type * as liveStallSweep from "../liveStallSweep.js";
import type * as lives from "../lives.js";
import type * as migrations from "../migrations.js";
import type * as overlay from "../overlay.js";
import type * as products from "../products.js";
import type * as recheck from "../recheck.js";
import type * as session from "../session.js";
import type * as shops from "../shops.js";
import type * as tiktok from "../tiktok.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  archiveSchedule: typeof archiveSchedule;
  catalog: typeof catalog;
  catalogSeed: typeof catalogSeed;
  config: typeof config;
  crons: typeof crons;
  dashboard: typeof dashboard;
  http: typeof http;
  "lib/legacyLiveSchema": typeof lib_legacyLiveSchema;
  "lib/liveArchive": typeof lib_liveArchive;
  "lib/liveConnection": typeof lib_liveConnection;
  "lib/liveIngest": typeof lib_liveIngest;
  "lib/liveTimeline": typeof lib_liveTimeline;
  "lib/liveUser": typeof lib_liveUser;
  "lib/overlay": typeof lib_overlay;
  "lib/products": typeof lib_products;
  "lib/requireUser": typeof lib_requireUser;
  "lib/tiktokQr": typeof lib_tiktokQr;
  "lib/tiktools": typeof lib_tiktools;
  lineup: typeof lineup;
  liveArchive: typeof liveArchive;
  liveArchiveBackfill: typeof liveArchiveBackfill;
  liveArchiveData: typeof liveArchiveData;
  liveEventsRetention: typeof liveEventsRetention;
  liveFeed: typeof liveFeed;
  liveIngest: typeof liveIngest;
  liveIngestWrites: typeof liveIngestWrites;
  liveRuntimeBackfill: typeof liveRuntimeBackfill;
  liveStallSweep: typeof liveStallSweep;
  lives: typeof lives;
  migrations: typeof migrations;
  overlay: typeof overlay;
  products: typeof products;
  recheck: typeof recheck;
  session: typeof session;
  shops: typeof shops;
  tiktok: typeof tiktok;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
