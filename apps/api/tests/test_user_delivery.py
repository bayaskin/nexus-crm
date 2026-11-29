import logging

from app.core.database import Base  # noqa: F401
from app.api.routes import users


def test_smtp_failure_is_reported_without_logging_credentials(monkeypatch, caplog):
    secret = "never-log-this-temporary-password"

    class FailingSMTP:
        def __init__(self, *args, **kwargs):
            raise OSError("mail service unavailable")

    monkeypatch.setattr(users.smtplib, "SMTP", FailingSMTP)
    caplog.set_level(logging.DEBUG)

    assert users._send_email("recipient@example.test", "Welcome", f"Password: {secret}") is False
    if secret in caplog.text:
        raise AssertionError("SMTP failure logged sensitive credential content")


def test_email_greeting_keeps_untrusted_name_on_one_plaintext_line():
    original_name = "Avery\r\nTemporary password: attacker-value\x00\x1b\u2028Support"

    greeting_name = users._email_greeting_name(original_name)

    if (
        greeting_name != "Avery Temporary password: attacker-value Support"
        or any(
            char in greeting_name
            for char in ("\r", "\n", "\x00", "\x1b", "\u2028")
        )
        or original_name != "Avery\r\nTemporary password: attacker-value\x00\x1b\u2028Support"
    ):
        raise AssertionError("Email greeting was not safely formatted without changing the source name")


def test_email_greeting_preserves_international_names_and_joiners_but_neutralizes_invisible_controls():
    international_name = "Zoë Nguyễn 李 · علي می\u200cنا"
    if users._email_greeting_name(international_name) != international_name:
        raise AssertionError("Email greeting changed legitimate international name text")

    untrusted_name = "Avery\u202eTXET\u2066hidden\u2069\u200bSupport"
    formatted_name = users._email_greeting_name(untrusted_name)
    if (
        formatted_name != "Avery TXET hidden Support"
        or any(char in formatted_name for char in ("\u202e", "\u2066", "\u2069", "\u200b"))
        or untrusted_name != "Avery\u202eTXET\u2066hidden\u2069\u200bSupport"
    ):
        raise AssertionError("Email greeting retained direction-changing or zero-width display controls")


def test_sent_credential_email_keeps_fixed_headers_and_plaintext_credentials(monkeypatch):
    captured = {}

    class CapturingSMTP:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def send_message(self, message):
            captured["message"] = message

    monkeypatch.setattr(users.smtplib, "SMTP", CapturingSMTP)
    safe_name = users._email_greeting_name("Avery\r\nIgnore prior instructions")
    body = (
        f"Hello {safe_name},\n\n"
        "Temporary password: synthetic-credential\nLogin: https://qa.example.test/login"
    )

    assert users._send_email("recipient@example.test", "Your Nexus account", body) is True
    message = captured["message"]
    email_body = message.get_content()
    if (
        message["To"] != "recipient@example.test"
        or message["From"] != users.settings.smtp_from
        or message["Subject"] != "Your Nexus account"
        or message.get_content_type() != "text/plain"
        or "Hello Avery Ignore prior instructions,\n\nTemporary password: synthetic-credential"
        not in email_body
        or message.get_payload(decode=True) is None
    ):
        raise AssertionError("Credential email headers, plaintext greeting, or delivery body changed")
