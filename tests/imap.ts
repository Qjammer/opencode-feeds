import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { setTimeout as delay } from "node:timers/promises"
import { pathToFileURL } from "node:url"

const [entry, smtpPort, imapPort] = process.argv.slice(2)
const { default: plugin } = await import(pathToFileURL(entry).href)
process.env.OPENCODE_FEEDS_IMAP_ACCOUNTS = JSON.stringify({
  alerts: { host: "127.0.0.1", port: Number(imapPort), user: "fixture", passwordEnv: "FEEDS_TEST_PASSWORD" },
})
process.env.FEEDS_TEST_PASSWORD = "fixture-password"

function sendMail(subject: string, expectedUnread: number) {
  execFileSync("python3", ["tests/mail_fixture.py", smtpPort, imapPort, subject, String(expectedUnread)], { stdio: "inherit", timeout: 15_000 })
}

const store = new Map<string, any>()
const tools = new Map<string, any>()
const delivered: { text: string }[] = []
const ctx = {
  storage: {
    scan: async () => ({ entries: [...store].map(([key, value]) => ({ key, value })) }),
    get: async (key: string) => structuredClone(store.get(key)),
    set: async (key: string, value: unknown) => store.set(key, structuredClone(value)),
    remove: async (key: string) => store.delete(key),
  },
  tool: { transform: (callback: any) => callback({ add: (tool: any) => tools.set(tool.name, tool) }) },
  event: { subscribe: () => ({ async *[Symbol.asyncIterator]() {} }) },
  session: { synthetic: async (notice: { text: string }) => delivered.push(notice), get: async () => ({ id: "test" }) },
}
const call = async (name: string, input: object, sessionID = "test") => JSON.parse((await tools.get(name).execute(input, { sessionID })).content)

let dispose = await plugin.setup(ctx)
try {
  sendMail("Existing", 1)
  const sub = await call("imap_subscribe", { account: "alerts" })
  assert.equal(sub.account, "alerts")
  assert.deepEqual(await call("imap_list", {}), [sub])
  assert.deepEqual(await call("feed_list", { all: true }), [])
  await assert.rejects(call("feed_unsubscribe", { id: sub.id }), /No feed subscription/)
  await assert.rejects(call("imap_update", { id: sub.id, include: "^New" }, "other"), /No IMAP subscription/)
  await call("imap_update", { id: sub.id, include: "^New" })

  async function poll() {
    // Reload with the stored cursor and hurry the next scheduled check.
    dispose()
    const subscription = store.get(`feed:${sub.id}`)
    const due = subscription.next = Date.now() - 1
    dispose = await plugin.setup(ctx)
    const deadline = Date.now() + 5000
    while (store.get(`feed:${sub.id}`).next === due && Date.now() < deadline) await delay(20)
    const state = store.get(`feed:${sub.id}`)
    assert.ok(state.next > due, "IMAP check did not complete")
    assert.equal(state.error, undefined)
  }

  await poll()
  assert.equal(delivered.length, 0)
  sendMail("New café alert", 2)
  sendMail("Filtered out", 3)
  await poll()
  assert.equal(delivered.length, 1)
  assert.match(delivered[0].text, /New café alert/)
  assert.match(delivered[0].text, /sender@example\.test/)
  assert.match(delivered[0].text, /2026-12-19T13:25:00.000Z/)
  assert.doesNotMatch(delivered[0].text, /BODY-CANARY/)
  await poll()
  assert.equal(delivered.length, 1)
  execFileSync("python3", ["tests/mail_fixture.py", smtpPort, imapPort, "", "3"], { stdio: "inherit", timeout: 15_000 })
  await call("imap_unsubscribe", { id: sub.id })
  assert.equal(store.size, 0)
  console.log("GreenMail integration passed: SMTP delivery, IMAPS, filtering, cursor persistence and unread flags")
} finally {
  dispose()
}
