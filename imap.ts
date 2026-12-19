import { createHash } from "node:crypto"
import type { Item } from "./index.ts"

export interface MailboxCursor {
  validity: string
  uid: number
}

export interface ImapAccount {
  host: string
  port?: number
  user: string
  passwordEnv: string
  folder?: string
}

export function imapAccounts(value: unknown) {
  const accounts = new Map<string, ImapAccount>()
  if (value === undefined) return accounts
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("`imapAccounts` must be an object.")
  for (const [name, account] of Object.entries(value)) {
    if (!/^[a-z0-9_-]+$/.test(name) || !account ||
        typeof account.host !== "string" || !account.host ||
        typeof account.user !== "string" || !account.user ||
        typeof account.passwordEnv !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(account.passwordEnv) ||
        (account.folder !== undefined && (typeof account.folder !== "string" || !account.folder || /[\x00\r\n]/.test(account.folder))) ||
        (account.port !== undefined && (!Number.isInteger(account.port) || account.port < 1 || account.port > 65535))) {
      throw new Error("Invalid IMAP account configuration. See IMAP in the README.")
    }
    accounts.set(name, account)
  }
  return accounts
}

/** Identifies the mailbox without storing account details or password values in subscriptions. */
export function mailboxIdentity(account: ImapAccount) {
  return createHash("sha256").update(JSON.stringify([
    account.host.toLowerCase(), account.port ?? 993, account.user, account.folder ?? "INBOX", account.passwordEnv,
  ])).digest("hex")
}

/** Read envelope metadata only, leaving mailbox flags untouched. */
export async function readMailbox(account: ImapAccount, cursor?: MailboxCursor) {
  const password = process.env[account.passwordEnv]
  if (!password) throw new Error("The IMAP account's password environment variable is not set.")
  const { ImapFlow } = await import("imapflow")
  const client = new ImapFlow({
    host: account.host,
    port: account.port ?? 993,
    secure: true,
    tls: { rejectUnauthorized: true },
    auth: { user: account.user, pass: password },
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  })
  client.on("error", () => {}) // Connection errors also reject the active command.
  let stage = "connect or authenticate to the server"
  try {
    await client.connect()
    stage = "open the folder read-only"
    const folder = await client.mailboxOpen(account.folder ?? "INBOX", { readOnly: true })
    const validity = String(folder.uidValidity)
    const latest = folder.uidNext - 1
    if (!/^\d+$/.test(validity) || !Number.isSafeInteger(latest) || latest < 0) throw new Error("Invalid mailbox UID state")
    const items: (Item & { uid: number })[] = []
    // A new UID namespace cannot be compared with the old one. Baseline it without replaying old mail.
    if (cursor?.validity !== validity) return { cursor: { validity, uid: latest }, items }
    if (latest <= cursor.uid) return { cursor, items }

    stage = "read message envelopes"
    const matches = await client.search({ uid: `${cursor.uid + 1}:${latest}` }, { uid: true })
    if (!matches) throw new Error("IMAP search failed")
    const uids = matches.sort((a, b) => a - b).slice(0, 20)
    if (uids.length) {
      for await (const message of client.fetch(uids, { envelope: true }, { uid: true })) {
        const envelope = message.envelope
        if (!envelope) throw new Error("Missing IMAP envelope")
        const sender = envelope.from?.[0]
        items.push({
          uid: message.uid,
          key: `${validity}:${message.uid}`,
          title: singleLine(envelope.subject || "(no subject)"),
          ...(sender ? { summary: `From: ${singleLine([sender.name, sender.address].filter(Boolean).join(" "))}` } : {}),
          ...(envelope.date && Number.isFinite(envelope.date.getTime()) ? { date: envelope.date.toISOString() } : {}),
          categories: [],
        })
      }
    }
    items.sort((a, b) => a.uid - b.uid)
    return { cursor: { validity, uid: matches.length > uids.length ? uids.at(-1)! : latest }, items }
  } catch {
    // Server replies can contain credentials or mailbox data. Never forward raw errors to a session or log.
    throw new Error(`IMAP could not ${stage}.`)
  } finally {
    client.close()
  }
}

function singleLine(value: string) {
  return value.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim().slice(0, 300)
}
