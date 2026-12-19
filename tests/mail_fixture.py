"""Append fixture mail and verify mailbox flags independently of the plugin."""

import imaplib
import os
import ssl
import sys
import time
from email.message import EmailMessage

host = "127.0.0.1"
imap_port, expected_unread, subject, folder = sys.argv[1:]
deadline = time.monotonic() + 10
tls = ssl.create_default_context(cafile=os.environ["NODE_EXTRA_CA_CERTS"])
while True:
    try:
        client = imaplib.IMAP4_SSL(host, int(imap_port), ssl_context=tls, timeout=3)
        break
    except ConnectionRefusedError:
        if time.monotonic() >= deadline:
            raise
        time.sleep(0.1)

with client:
    client.login("fixture", "fixture-password")
    if subject:
        if int(expected_unread) == 1:
            assert client.create(folder)[0] == "OK"
        mail = EmailMessage()
        mail["Subject"] = subject
        mail["From"] = "Test Sender <sender@example.test>"
        mail["To"] = "fixture@example.test"
        mail["Date"] = "Sat, 19 Dec 2026 13:25:00 +0000"
        mail.set_content("BODY-CANARY-DO-NOT-DELIVER")
        assert client.append(folder, None, None, mail.as_bytes())[0] == "OK"
    assert client.select(folder, readonly=True)[0] == "OK"
    status, ids = client.uid("search", None, "UNSEEN")
    assert status == "OK"
    assert len(ids[0].split()) == int(expected_unread), (expected_unread, ids)
