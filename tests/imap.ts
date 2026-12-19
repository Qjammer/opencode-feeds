import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { setTimeout as delay } from "node:timers/promises"
import { pathToFileURL } from "node:url"

const [entry, imapPort] = process.argv.slice(2)
const { default: plugin } = await import(pathToFileURL(entry).href)
process.env.FEEDS_TEST_PASSWORD = "fixture-password"

function checkMailbox(expectedUnread: number, subject = "", folder = "First") {
  execFileSync("python3", ["tests/mail_fixture.py", imapPort, String(expectedUnread), subject, folder], { stdio: "inherit", timeout: 15_000 })
}

const store = new Map<string, any>()
const tools = new Map<string, any>()
const otherTools = new Map<string, any>()
const delivered: { sessionID: string; text: string }[] = []
const account = { host: "127.0.0.1", port: Number(imapPort), user: "fixture", passwordEnv: "FEEDS_TEST_PASSWORD", folder: "First" }
const sessionLocations = new Map([
  ["test", { projectID: "first", location: { directory: "/first" } }],
  ["other", { projectID: "second", location: { directory: "/second" } }],
])
const ctx = {
  location: { directory: "/first", project: { id: "first" } },
  options: { imapAccounts: { alerts: account } },
  storage: {
    scan: async () => ({ entries: [...store].map(([key, value]) => ({ key, value })) }),
    get: async (key: string) => structuredClone(store.get(key)),
    set: async (key: string, value: unknown) => store.set(key, structuredClone(value)),
    remove: async (key: string) => store.delete(key),
  },
  tool: { transform: (callback: any) => callback({ add: (tool: any) => tools.set(tool.name, tool) }) },
  event: { subscribe: () => ({ async *[Symbol.asyncIterator]() {} }) },
  session: {
    synthetic: async (notice: { sessionID: string; text: string }) => delivered.push(notice),
    get: async ({ sessionID }: { sessionID: string }) => sessionLocations.get(sessionID),
  },
}
const other = {
  ...ctx,
  location: { directory: "/second", project: { id: "second" } },
  options: { imapAccounts: { alerts: { ...account, folder: "Second" } } },
  tool: { transform: (callback: any) => callback({ add: (tool: any) => otherTools.set(tool.name, tool) }) },
}
const call = async (name: string, input: object, sessionID = "test", registry = tools) => JSON.parse((await registry.get(name).execute(input, { sessionID })).content)

let dispose = await plugin.setup(ctx)
let disposeOther: (() => void) | undefined
try {
  checkMailbox(1, "Existing")
  const sub = await call("imap_subscribe", { account: "alerts" })
  assert.equal(sub.account, "alerts")
  assert.deepEqual(await call("imap_list", {}), [sub])
  assert.deepEqual(await call("feed_list", { all: true }), [])
  await assert.rejects(call("feed_unsubscribe", { id: sub.id }), /No feed subscription/)
  await assert.rejects(call("imap_update", { id: sub.id, include: "^New" }, "other"), /No IMAP subscription/)
  await call("imap_update", { id: sub.id, include: "^New" })

  async function waitForPolls(ids: string[], due: number) {
    const deadline = Date.now() + 5000
    while (ids.some(id => store.get(`feed:${id}`).next === due) && Date.now() < deadline) await delay(20)
    for (const id of ids) assert.ok(store.get(`feed:${id}`).next > due, "IMAP check did not complete")
  }

  async function poll(ids = [sub.id], config = ctx) {
    dispose()
    const due = Date.now() - 1
    for (const id of ids) store.get(`feed:${id}`).next = due
    dispose = await plugin.setup(config)
    await waitForPolls(ids, due)
  }

  await poll()
  assert.equal(delivered.length, 0)
  checkMailbox(2, "New café alert")
  checkMailbox(3, "Filtered out")
  checkMailbox(1, "Other existing", "Second")
  disposeOther = await plugin.setup(other)
  const otherSub = await call("imap_subscribe", { account: "alerts" }, "other", otherTools)
  assert.deepEqual(await call("imap_list", {}, "test", otherTools), [])
  await assert.rejects(call("imap_unsubscribe", { id: sub.id }, "test", otherTools), /No IMAP subscription/)
  checkMailbox(2, "Second project only", "Second")
  await poll([sub.id, otherSub.id])
  assert.equal(delivered.length, 2)
  for (const id of [sub.id, otherSub.id]) assert.equal(store.get(`feed:${id}`).error, undefined)
  const first = delivered.find(notice => notice.sessionID === "test")!
  const second = delivered.find(notice => notice.sessionID === "other")!
  assert.match(first.text, /New café alert/)
  assert.match(first.text, /sender@example\.test/)
  assert.match(first.text, /2026-12-19T13:25:00.000Z/)
  assert.doesNotMatch(first.text, /BODY-CANARY/)
  assert.match(second.text, /Second project only/)
  assert.doesNotMatch(second.text, /New café alert/)

  // Redirecting an existing alias must not redirect an existing subscription.
  const changed = { ...ctx, options: other.options }
  await poll([sub.id], changed)
  assert.match(store.get(`feed:${sub.id}`).error, /original IMAP mailbox configuration/)
  assert.equal(delivered.length, 2)

  // With only the second project's config loaded, the first project's alias is unavailable.
  dispose()
  disposeOther()
  const due = store.get(`feed:${sub.id}`).next = Date.now() - 1
  disposeOther = await plugin.setup(other)
  await waitForPolls([sub.id], due)
  assert.match(store.get(`feed:${sub.id}`).error, /original IMAP mailbox configuration/)
  await poll()
  assert.equal(store.get(`feed:${sub.id}`).error, undefined)
  assert.equal(delivered.length, 2)

  // A session moved into another project cannot receive mail from its old project.
  checkMailbox(4, "New after moving")
  const original = sessionLocations.get("test")!
  sessionLocations.set("test", sessionLocations.get("other")!)
  await poll()
  assert.match(store.get(`feed:${sub.id}`).error, /session is no longer/)
  assert.equal(delivered.length, 2)
  sessionLocations.set("test", original)
  await poll()
  assert.equal(delivered.length, 3)
  assert.match(delivered[2].text, /New after moving/)
  checkMailbox(4)
  checkMailbox(2, "", "Second")
  await call("imap_unsubscribe", { id: sub.id })
  await call("imap_unsubscribe", { id: otherSub.id }, "other", otherTools)
  assert.equal(store.size, 0)
  console.log("Dovecot integration passed: project alias isolation, account changes, IMAPS, filtering, cursor persistence and unread flags")
} finally {
  dispose()
  disposeOther?.()
}
