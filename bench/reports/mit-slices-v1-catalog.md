# MIT Historical Issue-Fix Slice Catalog (`mit-slices-v1`)

- **Generated**: `2026-12-25T11:51:30.627Z`
- **Repositories**: `9` SPDX-MIT repos (small: `4`, medium: `3`, large: `2`)
- **Total Verified Slices**: `63` (`3 small + 2 medium + 2 large` per repo)

## Repository Summary

| Repo | Tier | Lang | License | Source Files | Test Files | Qualified Pool |
|---|---|---|---|---:|---:|---:|
| [sindresorhus/ky](https://github.com/sindresorhus/ky) | `small` | TypeScript | `MIT` | 52 | 47 | 41 |
| [tj/commander.js](https://github.com/tj/commander.js) | `small` | JavaScript | `MIT` | 8 | 133 | 20 |
| [Delgan/loguru](https://github.com/Delgan/loguru) | `small` | Python | `MIT` | 19 | 260 | 33 |
| [unjs/ufo](https://github.com/unjs/ufo) | `small` | TypeScript | `MIT` | 7 | 17 | 21 |
| [axios/axios](https://github.com/axios/axios) | `medium` | JavaScript | `MIT` | 79 | 206 | 50 |
| [honojs/hono](https://github.com/honojs/hono) | `medium` | TypeScript | `MIT` | 211 | 171 | 49 |
| [pytest-dev/pytest](https://github.com/pytest-dev/pytest) | `medium` | Python | `MIT` | 117 | 128 | 49 |
| [vitejs/vite](https://github.com/vitejs/vite) | `large` | TypeScript | `MIT` | 199 | 645 | 21 |
| [sveltejs/svelte](https://github.com/sveltejs/svelte) | `large` | JavaScript | `MIT` | 397 | 10186 | 21 |

## sindresorhus/ky (`small`, TypeScript, 52 src files)

| Slice ID | Fix Tier | Issue | Merge Commit | Base SHA | Type | Gold Files | Src Churn | Test Files |
|---|---|---|---|---|---|---:|---:|---:|
| `sindresorhus-ky-S-217` | `small` | [#217](https://github.com/sindresorhus/ky/issues/217) Issue with Retries after v0.16.0 | [`55b2535a`](https://github.com/sindresorhus/ky/commit/55b2535ab02446c8f1ef93140495cc9f4ed61731) | `78814e74` | `squash-merge` | 1 | 4 | 1 |
| `sindresorhus-ky-S-726` | `small` | [#726](https://github.com/sindresorhus/ky/issues/726) NormalizedOptions in afterResponse hook has hooks | [`0f2f00a5`](https://github.com/sindresorhus/ky/commit/0f2f00a55592ccfe08c9a82a4d2db2a511f78e9b) | `b7572d09` | `squash-merge` | 1 | 18 | 1 |
| `sindresorhus-ky-S-254` | `small` | [#254](https://github.com/sindresorhus/ky/issues/254) Support custom JSON parser | [`95e7fd7c`](https://github.com/sindresorhus/ky/commit/95e7fd7cec8bed8bbeaf300e4fd1b6fb521ca145) | `71a8d59d` | `squash-merge` | 1 | 20 | 1 |
| `sindresorhus-ky-M-85` | `medium` | [#85](https://github.com/sindresorhus/ky/issues/85) TypeScript - Don't allow `body` option for GET and HEAD requ | [`66ea8a7a`](https://github.com/sindresorhus/ky/commit/66ea8a7aee7a652eed1f7a7aa3e01d72c57d29a3) | `cd33a63b` | `squash-merge` | 2 | 15 | 1 |
| `sindresorhus-ky-M-58` | `medium` | [#58](https://github.com/sindresorhus/ky/issues/58) TypeError relative URL after upgrading to 0.5.0 | [`d6f81762`](https://github.com/sindresorhus/ky/commit/d6f81762fb965f6ae60b86de96f1a9d46501e575) | `e800c7a8` | `squash-merge` | 2 | 7 | 1 |
| `sindresorhus-ky-L-408` | `large` | [#408](https://github.com/sindresorhus/ky/issues/408) Allow extend() to add hooks | [`0017053e`](https://github.com/sindresorhus/ky/commit/0017053ef28ce77e97b743e4619d80b88d35a5ec) | `786a9de9` | `squash-merge` | 2 | 27 | 1 |
| `sindresorhus-ky-L-584` | `large` | [#584](https://github.com/sindresorhus/ky/issues/584) HTTPError json as unknown/type | [`8e171f54`](https://github.com/sindresorhus/ky/commit/8e171f54c435215d9677ccb7f8ea8f6f89fac04a) | `4886b666` | `squash-merge` | 5 | 25 | 1 |

## tj/commander.js (`small`, JavaScript, 8 src files)

| Slice ID | Fix Tier | Issue | Merge Commit | Base SHA | Type | Gold Files | Src Churn | Test Files |
|---|---|---|---|---|---|---:|---:|---:|
| `tj-commander-js-S-302` | `small` | [#302](https://github.com/tj/commander.js/issues/302) <id> parameters not being shown in help | [`a03b9029`](https://github.com/tj/commander.js/commit/a03b902961dcd7eb05e1eecbd81f924807cb23d7) | `1444cf35` | `merge` | 1 | 4 | 1 |
| `tj-commander-js-S-727` | `small` | [#727](https://github.com/tj/commander.js/issues/727) Passing empty string for option on command is set to undefin | [`f5abcdb2`](https://github.com/tj/commander.js/commit/f5abcdb2d92669edd046c74523983cfe51f8c25c) | `d5ac7935` | `merge` | 1 | 6 | 1 |
| `tj-commander-js-S-560` | `small` | [#560](https://github.com/tj/commander.js/issues/560) Add support for -v to get the version | [`d5ac7935`](https://github.com/tj/commander.js/commit/d5ac7935e8816cd350c465b4bb96dd2ed8db543e) | `38f41bf0` | `merge` | 1 | 6 | 2 |
| `tj-commander-js-M-264` | `medium` | [#264](https://github.com/tj/commander.js/issues/264) implement Command.prototype.name() | [`4fd6aa66`](https://github.com/tj/commander.js/commit/4fd6aa6608b2e7ab770bc965735b0042fec3d657) | `1114d755` | `merge` | 1 | 6 | 1 |
| `tj-commander-js-M-346` | `medium` | [#346](https://github.com/tj/commander.js/issues/346) error when arg has same name as option | [`716dd375`](https://github.com/tj/commander.js/commit/716dd375a2a5d5e9c473c82cbadc58109c01d9be) | `481e9438` | `merge` | 1 | 8 | 1 |
| `tj-commander-js-L-414` | `large` | [#414](https://github.com/tj/commander.js/issues/414) Bug: mysterious "undefined" in the help text | [`1559b3ee`](https://github.com/tj/commander.js/commit/1559b3ee81cc5539b1a080321c95deeed380685b) | `86467e39` | `merge` | 1 | 26 | 1 |
| `tj-commander-js-L-372` | `large` | [#372](https://github.com/tj/commander.js/issues/372) Issues with 2.7.1 when using sub commands | [`dae78021`](https://github.com/tj/commander.js/commit/dae780215fe7f26e1bac1c245b158e59d0beb4c6) | `26664574` | `merge` | 1 | 56 | 3 |

## Delgan/loguru (`small`, Python, 19 src files)

| Slice ID | Fix Tier | Issue | Merge Commit | Base SHA | Type | Gold Files | Src Churn | Test Files |
|---|---|---|---|---|---|---:|---:|---:|
| `delgan-loguru-S-1595` | `small` | [#1595](https://github.com/Delgan/loguru/issues/1595) Fix non-ASCII digit handling in `parse_day()` (#1595) | [`e63fe537`](https://github.com/Delgan/loguru/commit/e63fe53769b66cc9ae0a89835cadbbfb94ba5b76) | `089ab367` | `squash-merge` | 1 | 2 | 1 |
| `delgan-loguru-S-1573` | `small` | [#1573](https://github.com/Delgan/loguru/issues/1573) Fix parse_time rejecting 12-hour times without space before  | [`5a371fa0`](https://github.com/Delgan/loguru/commit/5a371fa0ee42d884aaa761906bd4b842f6037c61) | `24e0d718` | `squash-merge` | 1 | 4 | 2 |
| `delgan-loguru-S-1577` | `small` | [#1577](https://github.com/Delgan/loguru/issues/1577) Fix colorized traceback of f-strings containing named Unicod | [`cfa245dc`](https://github.com/Delgan/loguru/commit/cfa245dc29ca09ed9f325e726eb5dbb7243d6ad3) | `5c87bd49` | `squash-merge` | 1 | 6 | 3 |
| `delgan-loguru-M-1596` | `medium` | [#1596](https://github.com/Delgan/loguru/issues/1596) Reject non-ASCII digits in 8-bit and RGB color tags | [`089ab367`](https://github.com/Delgan/loguru/commit/089ab3674cdc3af55f9dea14a67af3e3583d9ee1) | `c3e4e602` | `squash-merge` | 1 | 8 | 1 |
| `delgan-loguru-M-1305` | `medium` | [#1305](https://github.com/Delgan/loguru/issues/1305) Support for FORCE_COLOR | [`bc2ec9ab`](https://github.com/Delgan/loguru/commit/bc2ec9abe9285ba016b904b6dd82ccb8ce0fb2c1) | `3cfd03fb` | `squash-merge` | 1 | 9 | 1 |
| `delgan-loguru-L-906` | `large` | [#906](https://github.com/Delgan/loguru/issues/906) Logurus threaded lock is unsafe in async code | [`8c2044ef`](https://github.com/Delgan/loguru/commit/8c2044efdf0eae08745b6591a0be7cb80e9a51ff) | `2c585a1c` | `squash-merge` | 4 | 68 | 1 |
| `delgan-loguru-L-227` | `large` | [#227](https://github.com/Delgan/loguru/issues/227) Coroutine sink exceptions are not caught | [`1d113963`](https://github.com/Delgan/loguru/commit/1d11396329215ecb8c71d5e8d9b54171badf201c) | `aced68d4` | `squash-merge` | 4 | 109 | 3 |

## unjs/ufo (`small`, TypeScript, 7 src files)

| Slice ID | Fix Tier | Issue | Merge Commit | Base SHA | Type | Gold Files | Src Churn | Test Files |
|---|---|---|---|---|---|---:|---:|---:|
| `unjs-ufo-S-42` | `small` | [#42](https://github.com/unjs/ufo/issues/42) Improperly parsed hash in URLs with port | [`53a1ceaa`](https://github.com/unjs/ufo/commit/53a1ceaaefe07afb3add74ca55998d302a4ce218) | `f0241d4b` | `squash-merge` | 1 | 2 | 1 |
| `unjs-ufo-S-199` | `small` | [#199](https://github.com/unjs/ufo/issues/199) Add a without hash/fragment utility | [`11404da2`](https://github.com/unjs/ufo/commit/11404da26c9779fcb1fca1a159ada07d5e485f99) | `6b002301` | `squash-merge` | 1 | 4 | 1 |
| `unjs-ufo-S-64` | `small` | [#64](https://github.com/unjs/ufo/issues/64) `withoutBase` removes leading slash | [`fc72dd0b`](https://github.com/unjs/ufo/commit/fc72dd0b7e503c07e4788ebb7af6fb790c714035) | `cbdda7a4` | `squash-merge` | 1 | 7 | 1 |
| `unjs-ufo-M-52` | `medium` | [#52](https://github.com/unjs/ufo/issues/52) withHttp, withHttps not working | [`4f66249c`](https://github.com/unjs/ufo/commit/4f66249c2a5946483554ead832bb68db724b612e) | `82170f97` | `squash-merge` | 1 | 11 | 1 |
| `unjs-ufo-M-35` | `medium` | [#35](https://github.com/unjs/ufo/issues/35) handle leading dot for `joinURL` and `resolveURL` | [`0e060c7f`](https://github.com/unjs/ufo/commit/0e060c7f92744a6541bc22f3863cffe85f620480) | `b35d93df` | `squash-merge` | 1 | 12 | 1 |
| `unjs-ufo-L-19` | `large` | [#19](https://github.com/unjs/ufo/issues/19) `withTrailingSlash` does not handle queries | [`7655066f`](https://github.com/unjs/ufo/commit/7655066f6d8eee1bc7b6deae6fef76c4058b3fee) | `912399f0` | `squash-merge` | 1 | 16 | 1 |
| `unjs-ufo-L-166` | `large` | [#166](https://github.com/unjs/ufo/issues/166) Can the stringifyParsedURL method support non-ParseDURL type | [`4e4ba936`](https://github.com/unjs/ufo/commit/4e4ba936a938803635de77216eee6d44aecb0fb4) | `c9e385ec` | `squash-merge` | 1 | 27 | 1 |

## axios/axios (`medium`, JavaScript, 79 src files)

| Slice ID | Fix Tier | Issue | Merge Commit | Base SHA | Type | Gold Files | Src Churn | Test Files |
|---|---|---|---|---|---|---:|---:|---:|
| `axios-axios-S-6611` | `small` | [#6611](https://github.com/axios/axios/issues/6611) socketPath feature is broken at 1.7.7 | [`01e869dd`](https://github.com/axios/axios/commit/01e869dd28cefc52b144c8234e40cf3d56fcb182) | `97fb8af7` | `squash-merge` | 1 | 11 | 1 |
| `axios-axios-S-10807` | `small` | [#10807](https://github.com/axios/axios/issues/10807) Rewrite toJSONObject cycle detection with WeakSet (preserve  | [`f2b903fc`](https://github.com/axios/axios/commit/f2b903fceaa0a02cefd77f6b4b123c679605aae9) | `50618796` | `squash-merge` | 1 | 15 | 1 |
| `axios-axios-S-6929` | `small` | [#6929](https://github.com/axios/axios/issues/6929) Error 401 with the 'follow-redirects' library since version  | [`58d8a125`](https://github.com/axios/axios/commit/58d8a125bf8339b9079caf9359c82ac136da95b0) | `5aa9da03` | `squash-merge` | 1 | 24 | 1 |
| `axios-axios-M-10610` | `medium` | [#10610](https://github.com/axios/axios/issues/10610) Deprecation Warning: url.parse() is deprecated in Node.js v2 | [`947f7091`](https://github.com/axios/axios/commit/947f7091d849435220accd2e656f34c824810200) | `a04dd96d` | `squash-merge` | 2 | 6 | 1 |
| `axios-axios-M-5394` | `medium` | [#5394](https://github.com/axios/axios/issues/5394) node:util.types.isNativeError() is false for AxiosError | [`1c6a86dd`](https://github.com/axios/axios/commit/1c6a86dd2c0623ee1af043a8491dbc96d40e883b) | `5b5c1968` | `squash-merge` | 2 | 200 | 2 |
| `axios-axios-L-2587` | `large` | [#2587](https://github.com/axios/axios/issues/2587) Refactor mergeConfig without utils.deepMerge (#2844) | [`0d69a79c`](https://github.com/axios/axios/commit/0d69a79c81a475f1cca6d83d824eed1e5b0b045d) | `48794166` | `squash-merge` | 4 | 137 | 6 |
| `axios-axios-L-6546` | `large` | [#6546](https://github.com/axios/axios/issues/6546) url.indexOf is not a function | [`847d89b4`](https://github.com/axios/axios/commit/847d89b43654405d9a231e0b669832c2092b621f) | `40948863` | `squash-merge` | 4 | 83 | 3 |

## honojs/hono (`medium`, TypeScript, 211 src files)

| Slice ID | Fix Tier | Issue | Merge Commit | Base SHA | Type | Gold Files | Src Churn | Test Files |
|---|---|---|---|---|---|---:|---:|---:|
| `honojs-hono-S-4216` | `small` | [#4216](https://github.com/honojs/hono/issues/4216) feat(jsx): enable to add nonce to script tag generated | [`bcfd02bb`](https://github.com/honojs/hono/commit/bcfd02bb50fb015587aac7fe1745b5b2b61361ec) | `456fe463` | `squash-merge` | 1 | 6 | 1 |
| `honojs-hono-S-5580` | `small` | [#5580](https://github.com/honojs/hono/issues/5580) c.req.query(key) disagrees with c.req.query() when the key i | [`eb78ecaa`](https://github.com/honojs/hono/commit/eb78ecaabe26baa8addc053cf8a94b5b7603c001) | `06a45bc3` | `squash-merge` | 1 | 21 | 2 |
| `honojs-hono-S-5636` | `small` | [#5636](https://github.com/honojs/hono/issues/5636) fix(jsx/dom): reset a form's pending state when its action r | [`e86bdaf4`](https://github.com/honojs/hono/commit/e86bdaf4c98035b6a0fa8b76e84061e518813ce1) | `75ff8e3e` | `squash-merge` | 1 | 36 | 1 |
| `honojs-hono-M-4429` | `medium` | [#4429](https://github.com/honojs/hono/issues/4429) Bun adapter: TypeError: null is not an object (evaluating 'q | [`7d6d04ea`](https://github.com/honojs/hono/commit/7d6d04ea4b0d0ecbe4240fad5ad5878925c5814a) | `342ff3b5` | `squash-merge` | 2 | 11 | 1 |
| `honojs-hono-M-2912` | `medium` | [#2912](https://github.com/honojs/hono/issues/2912) RPC output type becomes `never` when returning an array of i | [`5beac4e2`](https://github.com/honojs/hono/commit/5beac4e2176c0bd068b66bd61a8ca6d86423a96b) | `fe0d7879` | `squash-merge` | 2 | 30 | 1 |
| `honojs-hono-L-3473` | `large` | [#3473](https://github.com/honojs/hono/issues/3473) jsx memo break hooks in client side | [`ea3d799c`](https://github.com/honojs/hono/commit/ea3d799cdf199781c8a38496003aa32bad1d255e) | `2bde76d3` | `squash-merge` | 4 | 61 | 1 |
| `honojs-hono-L-1154` | `large` | [#1154](https://github.com/honojs/hono/issues/1154) refactor(pattern-router): Use Object.assign for shortening t | [`2d6abaff`](https://github.com/honojs/hono/commit/2d6abaff5c8417d97d57b3f170578f2c8455d9c6) | `0e1755c9` | `squash-merge` | 4 | 36 | 3 |

## pytest-dev/pytest (`medium`, Python, 117 src files)

| Slice ID | Fix Tier | Issue | Merge Commit | Base SHA | Type | Gold Files | Src Churn | Test Files |
|---|---|---|---|---|---|---:|---:|---:|
| `pytest-dev-pytest-S-14909` | `small` | [#14909](https://github.com/pytest-dev/pytest/issues/14909) MonkeyPatch records stale undo entries when delattr/setitem/ | [`ae777851`](https://github.com/pytest-dev/pytest/commit/ae777851d8b324de5eb3d0e860c28b219ce3fcd8) | `431f3e1f` | `merge` | 1 | 8 | 1 |
| `pytest-dev-pytest-S-14635` | `small` | [#14635](https://github.com/pytest-dev/pytest/issues/14635) Error collecting tests on 9.1.1 - fixtures not found when a  | [`a933cf5d`](https://github.com/pytest-dev/pytest/commit/a933cf5de4d64192d1d588a851ca4e76eec71efc) | `35f21fdc` | `merge` | 1 | 24 | 1 |
| `pytest-dev-pytest-S-14552` | `small` | [#14552](https://github.com/pytest-dev/pytest/issues/14552) The old co_filename is used when test files/folders are move | [`f8ad1f6f`](https://github.com/pytest-dev/pytest/commit/f8ad1f6f95307ed5b7da9b73f1c585695bf2b51a) | `a453d653` | `merge` | 1 | 38 | 1 |
| `pytest-dev-pytest-M-12749` | `medium` | [#12749](https://github.com/pytest-dev/pytest/issues/12749) Don't auto-discover tests in particular folders | [`9d4f36d8`](https://github.com/pytest-dev/pytest/commit/9d4f36d87dae9a968fb527e2cb87e8a507b0beb3) | `e135d760` | `merge` | 2 | 14 | 1 |
| `pytest-dev-pytest-M-993` | `medium` | [#993](https://github.com/pytest-dev/pytest/issues/993) ImportError raised | [`5d85267e`](https://github.com/pytest-dev/pytest/commit/5d85267e3539968dad33937295b0a77b6c7eb7b3) | `59e7f3ad` | `merge` | 2 | 79 | 4 |
| `pytest-dev-pytest-L-14004` | `large` | [#14004](https://github.com/pytest-dev/pytest/issues/14004) Merge pull request #14098 from RonnyPfannschmidt/fix-14004-c | [`bd001370`](https://github.com/pytest-dev/pytest/commit/bd001370538cf19cced79376a74a9e46ea0fdf68) | `543b11f2` | `merge` | 4 | 230 | 2 |
| `pytest-dev-pytest-L-14329` | `large` | [#14329](https://github.com/pytest-dev/pytest/issues/14329) get_closest_marker is working unexpectedly | [`9255aa01`](https://github.com/pytest-dev/pytest/commit/9255aa01e48f47be636987293471a5b102d78c26) | `6665a79f` | `merge` | 6 | 228 | 3 |

## vitejs/vite (`large`, TypeScript, 199 src files)

| Slice ID | Fix Tier | Issue | Merge Commit | Base SHA | Type | Gold Files | Src Churn | Test Files |
|---|---|---|---|---|---|---:|---:|---:|
| `vitejs-vite-S-24526` | `small` | [#24526](https://github.com/vitejs/vite/issues/24526) build.license EISDIR error when a package ships a LICENSES d | [`e7606b86`](https://github.com/vitejs/vite/commit/e7606b866480ee91a45ffa1945b3ee1fabba80a1) | `ca567c5e` | `squash-merge` | 1 | 8 | 6 |
| `vitejs-vite-S-22863` | `small` | [#22863](https://github.com/vitejs/vite/issues/22863) Asset transform is missing on URL imports with bundledDev | [`ca32469c`](https://github.com/vitejs/vite/commit/ca32469c959b7515390db3bb671c196584c6129d) | `e6dcf986` | `squash-merge` | 1 | 59 | 5 |
| `vitejs-vite-S-22980` | `small` | [#22980](https://github.com/vitejs/vite/issues/22980) Add a "copy error" button to the dev server error overlay | [`1bfb74f9`](https://github.com/vitejs/vite/commit/1bfb74f93b5c48ae44e5eddb4c6d5e91529ba028) | `c8c84b27` | `squash-merge` | 1 | 196 | 1 |
| `vitejs-vite-M-23965` | `medium` | [#23965](https://github.com/vitejs/vite/issues/23965) `createServer()` keeps its file watcher open when `configure | [`c7326770`](https://github.com/vitejs/vite/commit/c7326770e1121733435e0527af972f387d64d344) | `b516bc2f` | `squash-merge` | 1 | 201 | 1 |
| `vitejs-vite-M-24405` | `medium` | [#24405](https://github.com/vitejs/vite/issues/24405) SSR build emits the client's worker chunk and assets when `b | [`1a875450`](https://github.com/vitejs/vite/commit/1a875450cf274ed4427e778993e0ddfd704bd712) | `694a698c` | `squash-merge` | 2 | 132 | 3 |
| `vitejs-vite-L-24444` | `large` | [#24444](https://github.com/vitejs/vite/issues/24444) fix(server): also apply `server.sourcemapIgnoreList` to `ign | [`bd5e13e2`](https://github.com/vitejs/vite/commit/bd5e13e2ef244921c6c5b4677dd6dc9e68be9d01) | `c271288a` | `squash-merge` | 3 | 28 | 1 |
| `vitejs-vite-L-24067` | `large` | [#24067](https://github.com/vitejs/vite/issues/24067) fix(build): keep `magicString` and `ast` in transform hook m | [`c0d590d6`](https://github.com/vitejs/vite/commit/c0d590d697bb21530f687ea094a36c943620232c) | `dda2a82c` | `squash-merge` | 3 | 28 | 1 |

## sveltejs/svelte (`large`, JavaScript, 397 src files)

| Slice ID | Fix Tier | Issue | Merge Commit | Base SHA | Type | Gold Files | Src Churn | Test Files |
|---|---|---|---|---|---|---:|---:|---:|
| `sveltejs-svelte-S-6843` | `small` | [#6843](https://github.com/sveltejs/svelte/issues/6843) [feat] Add support for binding to media element readyState | [`ea1acbfb`](https://github.com/sveltejs/svelte/commit/ea1acbfb3287487263ee62b0fb7fe0e9f793c376) | `83537b71` | `squash-merge` | 1 | 6 | 2 |
| `sveltejs-svelte-S-19965` | `small` | [#19965](https://github.com/sveltejs/svelte/issues/19965) `<svelte:boundary>` renders its children alongside the `fail | [`2185d00b`](https://github.com/sveltejs/svelte/commit/2185d00b751f361ddbd42311bad75888785100e1) | `a9cad9c0` | `squash-merge` | 1 | 8 | 2 |
| `sveltejs-svelte-S-19969` | `small` | [#19969](https://github.com/sveltejs/svelte/issues/19969) `<svelte:boundary>` renders its children again when a depend | [`a9cad9c0`](https://github.com/sveltejs/svelte/commit/a9cad9c01bf335463506bdd282c6d8dd40ac3dbf) | `fc2afc50` | `squash-merge` | 1 | 11 | 2 |
| `sveltejs-svelte-M-19952` | `medium` | [#19952](https://github.com/sveltejs/svelte/issues/19952) Removed event listeners are still invoked when a Svelte cust | [`fc2afc50`](https://github.com/sveltejs/svelte/commit/fc2afc507899017e36c6f1d4c2c6424918167e24) | `ea1acbfb` | `squash-merge` | 1 | 24 | 1 |
| `sveltejs-svelte-M-19689` | `medium` | [#19689](https://github.com/sveltejs/svelte/issues/19689) fix: report excessive template nesting before recursive comp | [`3179dd43`](https://github.com/sveltejs/svelte/commit/3179dd430b93a3a985fa264f366867665c686550) | `25821526` | `squash-merge` | 2 | 19 | 1 |
| `sveltejs-svelte-L-19931` | `large` | [#19931](https://github.com/sveltejs/svelte/issues/19931) Dynamic xlink:href={null} sets literal "null" instead of rem | [`60b1c6f1`](https://github.com/sveltejs/svelte/commit/60b1c6f1b23b5c9d16fa6b54560870a2e3cc53e3) | `975dbdc5` | `squash-merge` | 3 | 13 | 4 |
| `sveltejs-svelte-L-19138` | `large` | [#19138](https://github.com/sveltejs/svelte/issues/19138) `open` (and other DOM-property attributes) are rewritten on  | [`7bea3ae9`](https://github.com/sveltejs/svelte/commit/7bea3ae9c239548edcb6d64a442ef5c36d91fa6b) | `03ea0757` | `squash-merge` | 3 | 48 | 5 |
