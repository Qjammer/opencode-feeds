"""Inject fixture mail over SMTP and verify mailbox flags independently of the plugin."""

import imaplib
import os
import smtplib
import ssl
import sys
import time
from email.message import EmailMessage

host = "127.0.0.1"
smtp_port, imap_port, subject, expected_unread = sys.argv[1:]
deadline = time.monotonic() + 10

if subject:
    mail = EmailMessage()
    mail["Subject"] = subject
    mail["From"] = "Test Sender <sender@example.test>"
    mail["To"] = "fixture@example.test"
    mail["Date"] = "Sat, 19 Dec 2026 13:25:00 +0000"
    mail.set_content("BODY-CANARY-DO-NOT-DELIVER")
    while True:
        try:
            client = smtplib.SMTP(host, int(smtp_port), timeout=2)
            break
        except ConnectionRefusedError:
            if time.monotonic() >= deadline:
                raise
            time.sleep(0.1)
    with client:
        client.send_message(mail)

tls = ssl.create_default_context(cafile=os.environ["NODE_EXTRA_CA_CERTS"])
while True:
    with imaplib.IMAP4_SSL(host, int(imap_port), ssl_context=tls, timeout=3) as client:
        client.login("fixture", "fixture-password")
        assert client.select("INBOX", readonly=True)[0] == "OK"
        status, ids = client.uid("search", None, "UNSEEN")
        assert status == "OK"
        if len(ids[0].split()) == int(expected_unread):
            break
    if not subject or time.monotonic() >= deadline:
        raise AssertionError(f"Expected {expected_unread} unread messages; UIDs: {ids}")
    time.sleep(0.1)
