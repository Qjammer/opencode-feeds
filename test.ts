import assert from "node:assert/strict"
import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import plugin, { parseCategories, parseDuration, parseEvery, parseFeed, parseMinEvery, wanted } from "./index.ts"

// Parsing
const rss = `<?xml version="1.0"?><rss version="2.0"><channel><title>Example &amp; Co</title><link>https://example.com</link>
<item><title><![CDATA[Release 1.2 <beta>]]></title><link>https://example.com/1.2</link><guid isPermaLink="false">r12</guid>
<pubDate>Fri, 23 Oct 2026 10:00:00 GMT</pubDate><description>&lt;p&gt;Fixes &amp;amp; things&lt;/p&gt;</description></item>
<item><title>Release 1.1</title><link>https://example.com/1.1</link></item></channel></rss>`
const parsed = parseFeed(rss)
assert.equal(parsed.title, "Example & Co")
assert.equal(parsed.items.length, 2)
assert.deepEqual(parsed.items[0], { key: "r12", title: "Release 1.2 <beta>", link: "https://example.com/1.2", date: "Fri, 23 Oct 2026 10:00:00 GMT", summary: "Fixes & things", categories: [] })
assert.equal(parsed.items[1].key, "https://example.com/1.1")

const atom = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title type="text">Atom feed</title>
<link rel="self" href="https://example.com/feed.atom"/>
<entry><id>tag:example.com,2026:1</id><title>v2.0.0</title><link rel="alternate" type="text/html" href="https://example.com/v2"/>
<updated>2026-10-23T10:00:00Z</updated><content type="html">&lt;h1&gt;Breaking&lt;/h1&gt;</content></entry></feed>`
const parsedAtom = parseFeed(atom)
assert.equal(parsedAtom.title, "Atom feed")
assert.deepEqual(parsedAtom.items[0], { key: "tag:example.com,2026:1", title: "v2.0.0", link: "https://example.com/v2", date: "2026-10-23T10:00:00Z", summary: "Breaking", categories: [] })
assert.throws(() => parseFeed("<html><body>nope</body></html>"))

// Atom text content keeps its < and >; HTML content is stripped of tags.
const atomText = (attributes: string) => `<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>1</id><title>t</title>
<content${attributes}>Returns Array&lt;string&gt;,  see &lt;https://example.com/x&gt;</content></entry></feed>`
assert.equal(parseFeed(atomText(' type="text"')).items[0].summary, "Returns Array<string>, see <https://example.com/x>")
assert.equal(parseFeed(atomText("")).items[0].summary, "Returns Array<string>, see <https://example.com/x>")
assert.equal(parseFeed(atomText(' type="html"')).items[0].summary, "Returns Array , see")
assert.equal(parseFeed(atomText("").replace(/content/g, "summary")).items[0].summary, "Returns Array<string>, see <https://example.com/x>")

// Categories: Atom terms (self-closing or not), RSS texts.
const atomCategories = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>1</id><title>t</title>
<category term="type:comment"/><category term="own" label="Own"></category><category scheme="x" term=" entity:epic "/></entry></feed>`
assert.deepEqual(parseFeed(atomCategories).items[0].categories, ["type:comment", "own", "entity:epic"])
const rssCategories = `<rss><channel><category>channel-wide</category><item><title>t</title><category>Go</category>
<category domain="x"><![CDATA[a & b]]></category></item></channel></rss>`
assert.deepEqual(parseFeed(rssCategories).items[0].categories, ["Go", "a & b"])

assert.equal(parseEvery("30m"), 30 * 60_000)
assert.equal(parseEvery("1d2h"), 26 * 3600_000)
assert.throws(() => parseEvery("1m"), /at least 5m/)
assert.equal(parseEvery("1m", "1m"), 60_000)
assert.throws(() => parseEvery("soon"))
assert.equal(parseDuration("1m"), 60_000)
assert.equal(parseDuration("1m 30s"), 90_000)
assert.throws(() => parseDuration("0m"))

assert.equal(wanted({}, { key: "a", title: "v1.0-beta", categories: [] }), true)
assert.equal(wanted({ include: "^v1\\." }, { key: "a", title: "V1.0", categories: [] }), true)
assert.equal(wanted({ include: "^v1\\." }, { key: "a", title: "v2.0", categories: [] }), false)
assert.equal(wanted({ exclude: "beta|rc" }, { key: "a", title: "v1.0-BETA", categories: [] }), false)
const epic = { key: "a", title: "New epic", categories: ["type:created", "entity:epic", "own"] }
assert.equal(wanted({ categories: [["type:created", "entity:epic"]] }, epic), true)
assert.equal(wanted({ categories: [["type:created", "entity:issue"]] }, epic), false)
assert.equal(wanted({ categories: [["type:created", "entity:issue"], ["entity:epic"]] }, epic), true)
assert.equal(wanted({ categories: [["Entity:epic"]] }, epic), false)
assert.equal(wanted({ categories: [["type:created"]] }, { key: "a", title: "t", categories: [] }), false)
assert.equal(wanted({ categories: [["!own"]] }, epic), false)
assert.equal(wanted({ categories: [["!others"]] }, epic), true)
assert.equal(wanted({ categories: [["!own"]] }, { key: "a", title: "t", categories: [] }), true)
assert.equal(wanted({ categories: [["entity:epic", "!own"], ["type:created"]] }, epic), true)
assert.equal(wanted({ include: "^new", categories: [["entity:epic", "!others"]] }, epic), true)
assert.equal(wanted({ include: "^old", categories: [["entity:epic"]] }, epic), false)
assert.deepEqual(parseCategories([[" a ", "! b"], ["c"]]), [["a", "!b"], ["c"]])
assert.equal(parseCategories([]), undefined)
assert.throws(() => parseCategories(["a"]), /list of clauses/)
assert.throws(() => parseCategories([[]]), /Empty clause or term/)
assert.throws(() => parseCategories([["a", " "]]), /Empty clause or term/)
assert.throws(() => parseCategories([["!"]]), /Empty clause or term/)

// Plugin, with a mock context and fetch
let body = rss
let lastHeaders: Record<string, string> = {}
globalThis.fetch = (async (_url: string, init: any) => {
  lastHeaders = init.headers
  if (init.headers["if-none-match"] === `"${body.length}"`) return new Response(null, { status: 304 })
  return new Response(body, { status: 200, headers: { etag: `"${body.length}"` } })
}) as any

const store = new Map<string, unknown>()
const synthetic: any[] = []
const tools = new Map<string, any>()
const ctx = {
  options: {},
  storage: {
    get: async (key: string) => store.get(key),
    set: async (key: string, value: unknown) => void store.set(key, structuredClone(value)),
    remove: async (key: string) => void store.delete(key),
    scan: async ({ prefix }: { prefix: string }) => ({
      entries: [...store].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
    }),
  },
  session: {
    get: async ({ sessionID }: { sessionID: string }) => (sessionID.startsWith("ses_ok") ? { id: sessionID } : Promise.reject(new Error("not found"))),
    synthetic: async (input: any) => {
      if (!input.sessionID.startsWith("ses_ok")) throw new Error("not found")
      synthetic.push(input)
    },
  },
  tool: { transform: async (callback: any) => callback({ add: (tool: any) => tools.set(tool.name, tool) }) },
  event: { subscribe: () => ({ async *[Symbol.asyncIterator]() {} }) },
}
const dispose = await plugin.setup(ctx)
const call = async (name: string, input: any, sessionID = "ses_ok1") => JSON.parse((await tools.get(name).execute(input, { sessionID })).content)

const sub = await call("feed_subscribe", { url: "https://example.com/feed", title: "Example releases" })
assert.equal(sub.title, "Example releases")
assert.equal(sub.feedTitle, "Example & Co")
assert.equal(sub.items, 2)
await assert.rejects(call("feed_subscribe", { url: "https://example.com/feed" }), /already subscribed/)
await assert.rejects(call("feed_subscribe", { url: "ftp://x" }))
await assert.rejects(call("feed_subscribe", { url: "relative/feed.xml" }))
await assert.rejects(call("feed_subscribe", { url: "https://example.com/feed", every: "1m" }, "ses_ok2"))
await assert.rejects(call("feed_subscribe", { url: "https://example.com/feed", exclude: "(" }, "ses_ok2"), /Invalid `exclude` pattern/)
const other = await call("feed_subscribe", { url: "https://example.com/feed" }, "ses_ok2") // another session may subscribe too
assert.equal((await call("feed_list", {})).length, 1)
assert.equal((await call("feed_list", { all: true })).length, 2)
await call("feed_unsubscribe", { id: other.id })

const due = async () => {
  for (const [key, value] of store) store.set(key, { ...(value as any), next: Date.now() - 1000 })
  dispose2?.()
  dispose2 = await plugin.setup(ctx) // setup ticks immediately
  await new Promise((resolve) => setTimeout(resolve, 50))
}
let dispose2: any
dispose()

// Unchanged feed: conditional GET, no delivery.
await due()
assert.equal(lastHeaders["if-none-match"], `"${rss.length}"`)
assert.equal(synthetic.length, 0)

// Two new items, delivered oldest first in one message.
body = rss.replace("<item>", `<item><title>Release 1.4</title><guid>r14</guid></item><item><title>Release 1.3</title><guid>r13</guid></item><item>`)
await due()
assert.equal(synthetic.length, 1)
const text = synthetic[0].text
assert.ok(text.startsWith(`[Feed ${sub.id}] 2 new items in "Example & Co"`))
assert.ok(text.indexOf("Release 1.3") < text.indexOf("Release 1.4"))
assert.ok(text.includes("Subscription title: Example releases"))
assert.ok(synthetic[0].resume === true && /^msg_[0-9a-f]{32}$/.test(synthetic[0].id))

// Same items again: nothing new.
body = body + " "
await due()
assert.equal(synthetic.length, 1)

// Filters: only matching items are delivered; the others are marked as seen.
const filtered = await call("feed_subscribe", { url: "https://example.com/feed", include: "^release", exclude: "-rc" }, "ses_ok3")
assert.equal(filtered.include, "^release")
assert.equal(filtered.exclude, "-rc")
body = body.replace("<item>", `<item><title>Release 1.6-rc1</title><guid>r16rc1</guid></item><item><title>Other 2.0</title><guid>o20</guid></item><item><title>Release 1.5</title><guid>r15</guid></item><item>`)
await due()
const forFiltered = synthetic.filter((input) => input.sessionID === "ses_ok3")
assert.equal(forFiltered.length, 1)
assert.ok(forFiltered[0].text.includes("1 new item in"))
assert.ok(forFiltered[0].text.includes("Release 1.5"))
assert.ok(!forFiltered[0].text.includes("Release 1.6-rc1") && !forFiltered[0].text.includes("Other 2.0"))
assert.equal(synthetic.length, 3) // ses_ok1 got all three
body = body + " "
await due()
assert.equal(synthetic.length, 3)
await call("feed_unsubscribe", { id: filtered.id })

// Local files: read again only when the modification time changes.
const dir = await mkdtemp(join(tmpdir(), "opencode-feeds-"))
const path = join(dir, "feed.xml")
await writeFile(path, rss)
const local = await call("feed_subscribe", { url: path }, "ses_ok4")
assert.equal(local.url, pathToFileURL(path).href)
assert.equal(local.items, 2)
await due()
assert.equal(synthetic.length, 3)
await writeFile(path, rss.replace("<item>", `<item><title>Local 1.0</title><guid>l10</guid></item><item>`))
const later = new Date(Date.now() + 60_000)
await utimes(path, later, later)
await due()
const forLocal = synthetic.filter((input) => input.sessionID === "ses_ok4")
assert.equal(forLocal.length, 1)
assert.ok(forLocal[0].text.includes("Local 1.0"))
await due()
assert.equal(synthetic.length, 4)

// A missing file is an empty feed: no error, and everything in it is new once it is created.
await rm(path)
await due()
assert.equal((await call("feed_list", {}, "ses_ok4"))[0].error, undefined)
assert.equal(synthetic.length, 4)
await writeFile(path, rss.replace("<item>", `<item><title>Local 2.0</title><guid>l20</guid></item><item>`))
await due()
assert.equal(synthetic.length, 5)
assert.ok(synthetic[4].text.includes("1 new item in") && synthetic[4].text.includes("Local 2.0"))
await call("feed_unsubscribe", { id: local.id })

// Subscribing to a file that doesn't exist yet, by a path under ~/.
const home = process.env.HOME
process.env.HOME = dir
const pending = await call("feed_subscribe", { url: "~/later.xml" }, "ses_ok5")
process.env.HOME = home
assert.equal(pending.url, pathToFileURL(join(dir, "later.xml")).href)
assert.equal(pending.items, 0)
await due()
assert.equal(synthetic.length, 5)
await writeFile(join(dir, "later.xml"), rss)
await due()
const forPending = synthetic.filter((input) => input.sessionID === "ses_ok5")
assert.equal(forPending.length, 1)
assert.ok(forPending[0].text.includes("2 new items in"))
await call("feed_unsubscribe", { id: pending.id })
await rm(dir, { recursive: true })

// Fetch error is recorded and cleared by a later success.
const okFetch = globalThis.fetch
globalThis.fetch = (async () => new Response("down", { status: 503, statusText: "Service Unavailable" })) as any
await due()
assert.equal((await call("feed_list", {}))[0].error, "HTTP 503 Service Unavailable")
globalThis.fetch = okFetch
await due()
assert.equal((await call("feed_list", {}))[0].error, undefined)

// Deleted session: dropped on the next delivery attempt.
store.set("feed:feed_orphan", { ...(store.get(`feed:${sub.id}`) as any), id: "feed_orphan", sessionID: "ses_gone", seen: [], etag: undefined })
await due()
assert.equal(store.has("feed:feed_orphan"), false)

// Category filter: items matching any clause are delivered and show their categories.
const byCategory = await call("feed_subscribe", { url: "https://example.com/feed", categories: [["comment", "!own"], ["commit"]] }, "ses_ok6")
assert.deepEqual(byCategory.categories, [["comment", "!own"], ["commit"]])
assert.deepEqual((await call("feed_list", {}, "ses_ok6"))[0].categories, [["comment", "!own"], ["commit"]])
await assert.rejects(call("feed_subscribe", { url: "https://example.com/other", categories: ["own"] }, "ses_ok6"), /list of clauses/)
body = body.replace("<item>", `<item><title>Comment A</title><guid>ca</guid><category>comment</category><category>others</category></item>
<item><title>Comment B</title><guid>cb</guid><category>comment</category><category>own</category></item>
<item><title>Commit C</title><guid>cc</guid><category>commit</category><category>own</category></item>
<item><title>Check D</title><guid>cd</guid><category>check</category></item><item>`)
await due()
const forCategory = synthetic.filter((input) => input.sessionID === "ses_ok6")
assert.equal(forCategory.length, 1)
assert.ok(forCategory[0].text.includes("2 new items in"))
assert.ok(forCategory[0].text.includes("Comment A") && forCategory[0].text.includes("Commit C"))
assert.ok(!forCategory[0].text.includes("Comment B") && !forCategory[0].text.includes("Check D"))
assert.ok(forCategory[0].text.includes("categories: comment, others"))
const preview = await call("feed_subscribe", { url: "https://example.com/feed", categories: [["commit"]] }, "ses_ok7")
assert.deepEqual(preview.latest, [{ title: "Commit C", categories: ["commit", "own"] }])
await call("feed_unsubscribe", { id: preview.id })

// Updating: new settings apply from the next check, and items already seen stay seen, even those filtered out.
const changed = await call("feed_update", { id: byCategory.id, categories: [["check"]], title: "Checks", every: "1h" })
assert.deepEqual(changed.categories, [["check"]])
assert.equal(changed.title, "Checks")
assert.equal(changed.every, "1h")
body = body + " "
await due()
assert.equal(synthetic.filter((input) => input.sessionID === "ses_ok6").length, 1) // not Check D
body = body.replace("<item>", `<item><title>Check E</title><guid>ce</guid><category>check</category></item><item>`)
await due()
const afterUpdate = synthetic.filter((input) => input.sessionID === "ses_ok6")
assert.equal(afterUpdate.length, 2)
assert.ok(afterUpdate[1].text.includes("1 new item in") && afterUpdate[1].text.includes("Check E"))
assert.ok(afterUpdate[1].text.includes("Subscription title: Checks"))
const cleared = await call("feed_update", { id: byCategory.id, categories: [], title: "" })
assert.equal(cleared.categories, undefined)
assert.equal(cleared.title, undefined)
await assert.rejects(call("feed_update", { id: byCategory.id, include: "(" }), /Invalid `include` pattern/)
await assert.rejects(call("feed_update", { id: byCategory.id, every: "1m" }), /at least/)
assert.equal((await call("feed_list", {}, "ses_ok6"))[0].every, "1h")
await assert.rejects(call("feed_update", { id: "feed_nope" }), /No feed subscription/)

// A poll keeps changes made while it fetches, and doesn't bring back a subscription removed meanwhile.
const removed = await call("feed_subscribe", { url: "https://example.com/feed" }, "ses_ok8")
let release!: () => void
const gate = new Promise<void>((resolve) => (release = resolve))
globalThis.fetch = (async (url: string, init: any) => {
  await gate
  return okFetch(url, init)
}) as any
for (const [key, value] of store) store.set(key, { ...(value as any), next: Date.now() - 1000 })
dispose2()
dispose2 = await plugin.setup(ctx)
await new Promise((resolve) => setTimeout(resolve, 20))
await call("feed_update", { id: byCategory.id, title: "During" })
await call("feed_unsubscribe", { id: removed.id })
release()
await new Promise((resolve) => setTimeout(resolve, 50))
globalThis.fetch = okFetch
assert.equal(store.has(`feed:${removed.id}`), false)
assert.equal((await call("feed_list", {}, "ses_ok6"))[0].title, "During")
await call("feed_unsubscribe", { id: byCategory.id })

// Expiry: listed, changed by feed_update, and once passed the subscription is removed with a note that doesn't wake.
await assert.rejects(call("feed_subscribe", { url: "https://example.com/feed", expires: "soon" }, "ses_ok9"), /Invalid duration/)
await assert.rejects(call("feed_subscribe", { url: "https://example.com/feed", expires: "0d" }, "ses_ok9"), /longer than 0/)
const expiring = await call("feed_subscribe", { url: "https://example.com/feed", title: "PR 12", expires: "2d" }, "ses_ok9")
const expiresAt = Date.parse(expiring.expiresAt)
assert.ok(Math.abs(expiresAt - (Date.now() + 2 * 86_400_000)) < 5000)
assert.ok(Math.abs(Date.parse((await call("feed_update", { id: expiring.id, expires: "1d" })).expiresAt) - (Date.now() + 86_400_000)) < 5000)
assert.equal((await call("feed_update", { id: expiring.id, expires: "" })).expiresAt, undefined)
assert.equal((await call("feed_list", {}, "ses_ok9"))[0].expiresAt, undefined)
await call("feed_update", { id: expiring.id, expires: "1h" })
await due()
assert.ok(store.has(`feed:${expiring.id}`))
const before = synthetic.length
store.set(`feed:${expiring.id}`, { ...(store.get(`feed:${expiring.id}`) as any), expires: Date.now() - 1000 })
body = body.replace("<item>", `<item><title>After expiry</title><guid>ae</guid></item><item>`)
await due()
assert.equal(store.has(`feed:${expiring.id}`), false)
const notes = synthetic.slice(before).filter((input) => input.sessionID === "ses_ok9")
assert.equal(notes.length, 1)
assert.ok(notes[0].text.startsWith(`[Feed ${expiring.id}] Subscription to "Example & Co" (https://example.com/feed) expired`))
assert.ok(notes[0].text.includes("Subscription title: PR 12"))
assert.equal(notes[0].resume, false)
assert.deepEqual(await call("feed_list", {}, "ses_ok9"), [])
// An expired subscription of a deleted session is removed without a note.
store.set("feed:feed_gone", { ...(store.get(`feed:${sub.id}`) as any), id: "feed_gone", sessionID: "ses_gone", expires: Date.now() - 1000 })
await due()
assert.equal(store.has("feed:feed_gone"), false)

// The poller wakes when a subscription is due, not on a fixed tick.
store.set(`feed:${sub.id}`, { ...(store.get(`feed:${sub.id}`) as any), next: Date.now() + 300 })
dispose2()
dispose2 = await plugin.setup(ctx)
lastHeaders = {}
await new Promise((resolve) => setTimeout(resolve, 100))
assert.deepEqual(lastHeaders, {})
await new Promise((resolve) => setTimeout(resolve, 1100))
assert.ok(lastHeaders["if-none-match"])
assert.ok(Math.abs((store.get(`feed:${sub.id}`) as any).next - (Date.now() + 30 * 60_000)) < 5000)

// A slow feed doesn't hold up the others, and isn't checked again while its check runs.
const slowFeed = await call("feed_subscribe", { url: "https://slow.example.com/feed" })
// Stored after the slow feed, so a poller that checks one at a time would reach it last.
const fastEntry = store.get(`feed:${sub.id}`)
store.delete(`feed:${sub.id}`)
store.set(`feed:${sub.id}`, fastEntry)
let slowFetches = 0
let releaseSlow!: () => void
const slowGate = new Promise<void>((resolve) => (releaseSlow = resolve))
globalThis.fetch = (async (url: string, init: any) => {
  if (url.includes("slow")) {
    slowFetches++
    await slowGate
  }
  return okFetch(url, init)
}) as any
await due()
assert.ok((store.get(`feed:${sub.id}`) as any).next > Date.now())
assert.ok((store.get(`feed:${slowFeed.id}`) as any).next < Date.now())
await new Promise((resolve) => setTimeout(resolve, 1100))
assert.equal(slowFetches, 1)
releaseSlow()
await new Promise((resolve) => setTimeout(resolve, 50))
globalThis.fetch = okFetch
assert.ok((store.get(`feed:${slowFeed.id}`) as any).next > Date.now())
await call("feed_unsubscribe", { id: slowFeed.id })

await call("feed_unsubscribe", { id: sub.id })
assert.equal(store.size, 0)
dispose2()

// The minEvery option lowers the floor, and the tool descriptions show it.
assert.ok(tools.get("feed_subscribe").description.includes("(default 30m, at least 5m)"))
const fast = await plugin.setup({ ...ctx, options: { minEvery: "5s" } })
assert.ok(tools.get("feed_subscribe").description.includes("(default 30m, at least 5s)"))
assert.ok(tools.get("feed_update").input.properties.every.description.includes("at least 5s"))
const quick = await call("feed_subscribe", { url: "https://example.com/feed", every: "5s" })
assert.equal(quick.every, "5s")
assert.equal((await call("feed_update", { id: quick.id, every: "1m30s" })).every, "1m30s")
await call("feed_unsubscribe", { id: quick.id })
fast()
const slow = await plugin.setup({ ...ctx, options: { minEvery: "2h" } })
assert.ok(tools.get("feed_subscribe").description.includes("(default 2h, at least 2h)"))
await assert.rejects(call("feed_subscribe", { url: "https://example.com/feed", every: "1h" }), /at least 2h/)
slow()
await assert.rejects(plugin.setup({ ...ctx, options: { minEvery: "4s" } }), /at least 5s/)
await assert.rejects(plugin.setup({ ...ctx, options: { minEvery: "5ms" } }), /Invalid duration/)
await assert.rejects(plugin.setup({ ...ctx, options: { minEvery: 60 } }), /must be a duration/)
assert.equal(parseMinEvery(undefined), "5m")
assert.equal(parseMinEvery(" 1m "), "1m")
assert.equal(store.size, 0)

// IMAP uses its own tools, and account aliases must be configured on the server.
const previousAccounts = process.env.OPENCODE_FEEDS_IMAP_ACCOUNTS
delete process.env.OPENCODE_FEEDS_IMAP_ACCOUNTS
const disposeImap = await plugin.setup(ctx)
try {
  await assert.rejects(call("feed_subscribe", { url: "imap://alerts" }), /http, https or file/)
  await assert.rejects(call("imap_subscribe", { account: "unknown" }), /not configured/)
  assert.deepEqual(await call("imap_list", {}), [])
  assert.equal(store.size, 0)
} finally {
  disposeImap()
  if (previousAccounts !== undefined) process.env.OPENCODE_FEEDS_IMAP_ACCOUNTS = previousAccounts
}
console.log("ok")
