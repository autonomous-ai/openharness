"""Unit tests for mail_to_fo.py: the mail-to-text step, the state file and the daemon's socket. Run: python3 -m unittest -v"""
import json
import os
import select
import shutil
import socket
import tempfile
import threading
import unittest
from unittest import mock
from email.mime.application import MIMEApplication
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText

import mail_to_fo as m


def multipart(plain=None, html=None, attachment=None, subject="Hello", sender="a@example.com"):
    msg = MIMEMultipart("mixed")
    alt = MIMEMultipart("alternative")
    if plain is not None:
        alt.attach(MIMEText(plain, "plain", "utf-8"))
    if html is not None:
        alt.attach(MIMEText(html, "html", "utf-8"))
    msg.attach(alt)
    if attachment is not None:
        part = MIMEApplication(attachment, Name="cv.pdf")
        part["Content-Disposition"] = 'attachment; filename="cv.pdf"'
        msg.attach(part)
    msg["Subject"] = subject
    msg["From"] = sender
    return msg.as_bytes()


class MailToText(unittest.TestCase):
    def test_prefers_plain_part(self):
        raw = multipart(plain="Plain words.", html="<p>HTML words.</p>")
        self.assertEqual(m.mail_summary(raw)["body"], "Plain words.")

    def test_html_only_is_stripped(self):
        raw = multipart(html="<html><head><title>T</title><style>p{color:red}</style></head>"
                             "<body><script>alert(1)</script><p>Hi &amp; welcome,</p>"
                             "<p>see <b>you</b>\n   soon</p></body></html>")
        body = m.mail_summary(raw)["body"]
        self.assertEqual(body, "Hi & welcome,\n\nsee you soon")
        for leftover in ("<", ">", "color:red", "alert", "T\n"):
            self.assertNotIn(leftover, body)

    def test_html_line_breaks(self):
        self.assertEqual(m.html_to_text("Line one<br>Line two<br/>Line three"), "Line one\nLine two\nLine three")

    def test_attachment_skipped(self):
        raw = multipart(plain="See attached.", attachment=b"%PDF-1.4 binary")
        self.assertEqual(m.mail_summary(raw)["body"], "See attached.")

    def test_rfc2047_headers_decoded(self):
        raw = (b"From: =?UTF-8?B?Wm/DqyBNw7xsbGVy?= <zoe@example.com>\r\n"
               b"Subject: =?UTF-8?Q?Interview_invitation_=E2=80=93_next_steps?=\r\n"
               b"Content-Type: text/plain; charset=utf-8\r\n\r\nBody\r\n")
        summary = m.mail_summary(raw)
        self.assertEqual(summary["from"], "Zoë Müller <zoe@example.com>")
        self.assertEqual(summary["subject"], "Interview invitation – next steps")

    def test_non_utf8_charset(self):
        raw = "Subject: x\r\nContent-Type: text/plain; charset=iso-8859-1\r\n\r\ncaf\xe9\r\n".encode("latin-1")
        self.assertEqual(m.mail_summary(raw)["body"], "café")

    def test_body_cut_to_limit(self):
        raw = multipart(plain="word " * 1000)
        body = m.mail_summary(raw)["body"]
        self.assertLessEqual(len(body), m.BODY_LIMIT)
        self.assertTrue(body.endswith("…"))
        short = m.mail_summary(multipart(plain="short"))["body"]
        self.assertEqual(short, "short")

    def test_text_has_instruction_and_fields(self):
        text = m.mail_to_text(multipart(plain="Interview on Monday.", subject="Interview", sender="HR <hr@co.example>"))
        self.assertTrue(text.startswith(m.INSTRUCTION))
        self.assertIn("From: HR <hr@co.example>", text)
        self.assertIn("Subject: Interview", text)
        self.assertIn("GLANCE applied=", text)
        self.assertTrue(text.rstrip().endswith("Interview on Monday."))

    def test_missing_subject_and_empty_body(self):
        raw = b"From: a@example.com\r\nContent-Type: text/plain\r\n\r\n"
        text = m.mail_to_text(raw)
        self.assertIn("Subject: (no subject)", text)
        self.assertIn("(empty body)", text)

    def test_sample_email(self):
        with open(os.path.join(os.path.dirname(__file__), "sample.eml"), "rb") as f:
            summary = m.mail_summary(f.read())
        self.assertEqual(summary["subject"], "Interview invitation – Frontend Engineer")
        self.assertIn("Monday, Oct 20 at 10:00 AM", summary["body"])
        self.assertNotIn("color:red", summary["body"])


class State(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.dir.name, "state.json")

    def tearDown(self):
        self.dir.cleanup()

    def test_missing_or_broken_file_is_empty(self):
        self.assertEqual(m.load_state(self.path), {"agents": {}, "folders": {}})
        with open(self.path, "w") as f:
            f.write("{not json")
        self.assertEqual(m.load_state(self.path), {"agents": {}, "folders": {}})

    def test_round_trip_keeps_agent_and_uids(self):
        state = m.load_state(self.path)
        state["agents"]["fo"] = "cloud_abc"
        entry = m.folder_state(state, "INBOX", "42")
        m.mark_handled(entry, "7")
        m.mark_handled(entry, "7")
        m.save_state(self.path, state)
        again = m.load_state(self.path)
        self.assertEqual(again["agents"], {"fo": "cloud_abc"})
        self.assertTrue(m.is_handled(m.folder_state(again, "INBOX", "42"), "7"))
        self.assertEqual(again["folders"]["INBOX"]["handled"], ["7"])
        self.assertFalse(os.path.exists(self.path + ".tmp"))

    def test_state_holds_no_mail(self):
        state = m.load_state(self.path)
        m.mark_handled(m.folder_state(state, "INBOX", "1"), "9")
        m.save_state(self.path, state)
        with open(self.path) as f:
            self.assertEqual(set(json.load(f)), {"agents", "folders"})

    def test_uidvalidity_change_forgets_uids(self):
        state = m.load_state(self.path)
        m.mark_handled(m.folder_state(state, "INBOX", "1"), "5")
        self.assertFalse(m.is_handled(m.folder_state(state, "INBOX", "2"), "5"))

    def test_handled_list_is_bounded(self):
        state = m.load_state(self.path)
        entry = m.folder_state(state, "INBOX", "1")
        for uid in range(m.UID_MEMORY + 10):
            m.mark_handled(entry, str(uid))
        self.assertEqual(len(entry["handled"]), m.UID_MEMORY)
        self.assertTrue(m.is_handled(entry, str(m.UID_MEMORY + 9)))
        self.assertFalse(m.is_handled(entry, "0"))


class FakeImap:
    """Enough of imaplib.IMAP4_SSL for poll_once: one folder, messages by UID, flags recorded."""

    def __init__(self, messages, unseen):
        self.messages, self.unseen, self.stored, self.readonly = messages, unseen, [], None

    def __call__(self, host, ssl_context=None):
        return self

    def login(self, user, password):
        return "OK", [b"ok"]

    def select(self, folder, readonly=False):
        self.readonly = readonly
        return "OK", [str(len(self.messages)).encode()]

    def response(self, code):
        return code, [b"777"]

    def uid(self, command, *args):
        if command == "search":
            return "OK", [" ".join(self.unseen).encode()]
        if command == "fetch":
            return "OK", [(b"1 (BODY[] {n}", self.messages[args[0]]), b")"]
        if command == "store":
            self.stored.append(args[0])
            return "OK", []

    def logout(self):
        pass


class FakeDaemon:
    def __init__(self, port):
        pass

    def close(self):
        pass


class Poll(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.dir.name, "state.json")
        self.sent = []
        self.saved = (m.imaplib.IMAP4_SSL, m.Daemon, m.deliver)
        m.Daemon = FakeDaemon
        m.deliver = lambda daemon, state, path, engine, text: self.sent.append(text)

    def tearDown(self):
        m.imaplib.IMAP4_SSL, m.Daemon, m.deliver = self.saved
        self.dir.cleanup()

    def run_poll(self, imap, mark_read=False):
        m.imaplib.IMAP4_SSL = imap
        config = {"IMAP_HOST": "imap.example", "IMAP_USER": "u", "IMAP_APP_PASSWORD": "p", "IMAP_FOLDER": "INBOX"}
        state = m.load_state(self.path)
        return m.poll_once(config, state, self.path, "fo", 1, mark_read)

    def test_new_mail_sent_once_and_left_unread(self):
        imap = FakeImap({"5": multipart(plain="one", subject="A"), "6": multipart(plain="two", subject="B")}, ["5", "6"])
        self.assertEqual(self.run_poll(imap), 2)
        self.assertEqual(len(self.sent), 2)
        self.assertTrue(imap.readonly)
        self.assertEqual(imap.stored, [])
        self.assertEqual(self.run_poll(imap), 0)
        self.assertEqual(len(self.sent), 2)
        self.assertEqual(m.load_state(self.path)["folders"]["INBOX"], {"uidvalidity": "777", "handled": ["5", "6"]})

    def test_mark_read(self):
        imap = FakeImap({"5": multipart(plain="one")}, ["5"])
        self.run_poll(imap, mark_read=True)
        self.assertFalse(imap.readonly)
        self.assertEqual(imap.stored, ["5"])


class Env(unittest.TestCase):
    def test_parses_quotes_and_comments(self):
        with tempfile.NamedTemporaryFile("w", suffix=".env", delete=False) as f:
            f.write("# comment\nIMAP_HOST=imap.gmail.com\nIMAP_APP_PASSWORD=\"abcd efgh ijkl mnop\"\n\nPOLL_SECONDS=30\n")
        try:
            values = m.load_env(f.name)
        finally:
            os.unlink(f.name)
        self.assertEqual(values["IMAP_HOST"], "imap.gmail.com")
        self.assertEqual(values["IMAP_APP_PASSWORD"], "abcd efgh ijkl mnop")
        self.assertEqual(values["POLL_SECONDS"], "30")


P = 18473
LONG = "/" + "x" * 100
LONG_HASH = "e50e7828cbafcbee"  # sha256(LONG), its first 16 hex digits
# The example the CLI pins for every client that copies its rule (cli/src/lib/localSocket.spec.ts).
LONG_HOME = "/home/" + "u" * 80
LONG_HOME_HASH = "410894cc1bc77e10"  # sha256(LONG_HOME + "/.local/share/harness/cli/data"), first 16 hex digits


def short_folder(test):
    """A new 0700 folder under /tmp, removed after [test]: short enough for a socket path on macOS, whose own temp
    folder is about 50 bytes deep."""
    folder = tempfile.mkdtemp(prefix="mf-", dir="/tmp")
    test.addCleanup(shutil.rmtree, folder, True)
    return folder


class SocketPath(unittest.TestCase):
    def test_fits_beside_the_data_folder(self):
        self.assertEqual(m.daemon_socket_path(P, {"ADAPTER_DATA_DIR": "/d"}, "linux"), "/d/daemon-18473.sock")

    def test_macos_default(self):
        home = short_folder(self)
        self.assertEqual(m.daemon_socket_path(P, {"HOME": home}, "darwin"), f"{home}/.harness/cli/data/daemon-18473.sock")

    def test_relative_adapter_data_dir_is_under_home(self):
        def data(value):
            return m.daemon_data_dir({"HOME": "/h", "ADAPTER_DATA_DIR": value}, "darwin")
        self.assertEqual(data("data"), "/h/data")
        self.assertEqual(data("../d/./x"), "/d/x")
        self.assertEqual(data(""), "/h/.harness/cli/data")
        # Absolute: as written, since a short folder's name is the hash of this text.
        self.assertEqual(data("/d//x"), "/d//x")

    def test_linux_roots(self):
        home = short_folder(self)

        def data(**env):
            return m.daemon_data_dir({"HOME": home, **env}, "linux")
        self.assertEqual(data(), f"{home}/.local/share/harness/cli/data")  # a fresh install
        os.mkdir(f"{home}/.harness")
        self.assertEqual(data(), f"{home}/.harness/cli/data")  # not moved yet
        os.makedirs(f"{home}/.local/share/harness")
        open(f"{home}/.local/share/harness/.harness-root", "w").close()
        self.assertEqual(data(), f"{home}/.local/share/harness/cli/data")  # moved
        os.makedirs(f"{home}/xd/harness")
        open(f"{home}/xd/harness/.harness-root", "w").close()
        self.assertEqual(data(XDG_DATA_HOME=f"{home}/xd"), f"{home}/xd/harness/cli/data")
        self.assertEqual(data(XDG_DATA_HOME="xd"), f"{home}/.local/share/harness/cli/data")  # relative: ignored

    def test_too_long_goes_under_the_state_root(self):
        self.assertEqual(m.daemon_socket_path(P, {"ADAPTER_DATA_DIR": LONG, "HOME": "/h"}, "linux"),
                         f"/h/.local/state/harness/s/{LONG_HASH}/daemon-18473.sock")
        self.assertEqual(m.daemon_socket_path(P, {"ADAPTER_DATA_DIR": LONG, "HOME": "/h", "XDG_STATE_HOME": "/st"}, "linux"),
                         f"/st/harness/s/{LONG_HASH}/daemon-18473.sock")
        self.assertIsNone(m.daemon_socket_path(P, {"ADAPTER_DATA_DIR": LONG, "HOME": "/" + "h" * 100}, "linux"))

    def test_long_home_pinned_example(self):
        runtime = short_folder(self)

        def path(runtime_dir, platform="linux", home=LONG_HOME):
            return m.daemon_socket_path(P, {"HOME": home, "ADAPTER_DATA_DIR": LONG_HOME + "/.local/share/harness/cli/data",
                                            "XDG_STATE_HOME": "/st", "XDG_RUNTIME_DIR": runtime_dir}, platform)
        self.assertEqual(path(runtime), f"{runtime}/harness/{LONG_HOME_HASH}/daemon-18473.sock")
        state = f"/st/harness/s/{LONG_HOME_HASH}/daemon-18473.sock"
        for mode in (0o755, 0o1700):
            os.chmod(runtime, mode)
            with self.subTest(mode=oct(mode)):
                self.assertEqual(path(runtime), state)
        os.chmod(runtime, 0o700)
        link = runtime + "-link"
        os.symlink(runtime, link)
        self.addCleanup(os.unlink, link)
        open(f"{runtime}/file", "w").close()
        for value in (link, f"{runtime}/file", f"{runtime}/missing", "", "run/user/1000"):
            with self.subTest(runtime=value):
                self.assertEqual(path(value), state)
        self.assertEqual(path(runtime, "darwin", "/h"), f"/h/.harness/s/{LONG_HOME_HASH}/daemon-18473.sock")


class Privacy(unittest.TestCase):
    def test_owner_only_socket_in_a_private_folder(self):
        folder = short_folder(self)
        path = os.path.join(folder, "daemon-1.sock")
        bound = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.addCleanup(bound.close)
        bound.bind(path)
        os.chmod(path, 0o600)
        self.assertTrue(m.socket_is_private(path))
        os.chmod(path, 0o666)
        self.assertFalse(m.socket_is_private(path))
        os.chmod(path, 0o600)
        os.chmod(folder, 0o777)
        self.assertFalse(m.socket_is_private(path))
        os.chmod(folder, 0o700)
        plain = os.path.join(folder, "file")
        open(plain, "w").close()
        os.chmod(plain, 0o600)
        self.assertFalse(m.socket_is_private(plain))
        self.assertFalse(m.socket_is_private(os.path.join(folder, "missing")))


class Served:
    """A listening socket answered on a thread of its own, one connection at a time, until stopped. A socket pair
    wakes it to stop, so nothing polls."""

    def __init__(self, listener, answer):
        self.listener, self.answer, self.taken = listener, answer, 0
        self.wake, self.waker = socket.socketpair()
        self.thread = threading.Thread(target=self._serve, daemon=True)
        self.thread.start()

    def _serve(self):
        while True:
            ready, _, _ = select.select([self.listener, self.wake], [], [])
            if self.wake in ready:
                return
            conn, _ = self.listener.accept()
            self.taken += 1
            with conn:
                conn.settimeout(5)
                try:
                    self.answer(conn)
                except OSError:
                    pass

    def stop(self):
        """Every connection it took, those still waiting to be accepted too."""
        if self.thread.is_alive():
            self.waker.send(b"x")
            self.thread.join(10)
        if self.listener.fileno() != -1:
            self.listener.setblocking(False)
            try:
                while True:
                    self.listener.accept()[0].close()
                    self.taken += 1
            except OSError:
                pass
            for each in (self.listener, self.wake, self.waker):
                each.close()
        return self.taken


def read_head(conn):
    head = b""
    while b"\r\n\r\n" not in head:
        chunk = conn.recv(4096)
        if not chunk:
            break
        head += chunk
    return head


def refuse(conn):
    """What the daemon's TCP port answers since audit H1 to a client without its credential."""
    read_head(conn)
    conn.sendall(b"HTTP/1.1 401 Unauthorized\r\n\r\n")


class Connect(unittest.TestCase):
    """mail_to_fo.Daemon reaches the daemon over its socket in ADAPTER_DATA_DIR. The daemon's configured port is a TCP
    trap that answers 401 and must hear nothing."""

    def setUp(self):
        self.folder = short_folder(self)
        env = mock.patch.dict(os.environ, {"ADAPTER_DATA_DIR": self.folder})
        env.start()
        self.addCleanup(env.stop)
        self.trap = Served(socket.create_server(("127.0.0.1", 0)), refuse)
        self.addCleanup(self.trap.stop)
        self.port = self.trap.listener.getsockname()[1]
        self.path = os.path.join(self.folder, f"daemon-{self.port}.sock")
        self.heads = []

    def tearDown(self):
        self.assertEqual(self.trap.stop(), 0, "the client dialled the daemon's TCP port")

    def serve(self, answer):
        """A fake daemon on the socket, 0600 in the 0700 folder."""
        listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        listener.bind(self.path)
        os.chmod(self.path, 0o600)
        listener.listen()
        daemon = Served(listener, answer)
        self.addCleanup(daemon.stop)
        return daemon

    def upgrade(self, conn):
        self.heads.append(read_head(conn))
        frame = b'{"type":"connected"}'
        conn.sendall(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n"
                     + bytes([0x81, len(frame)]) + frame)
        while conn.recv(4096):  # until the client closes
            pass

    def unreachable(self):
        with self.assertRaises(m.DaemonError) as caught:
            m.Daemon(self.port, machine_id="m1")
        self.assertEqual(caught.exception.code, "DAEMON_UNREACHABLE")
        return str(caught.exception)

    def test_connects_over_the_socket_never_tcp(self):
        self.serve(self.upgrade)
        m.Daemon(self.port, machine_id="m1").close()
        [head] = self.heads
        self.assertTrue(head.startswith(b"GET /api/local-ws HTTP/1.1\r\n"), head)
        self.assertIn(b"\r\nHost: localhost\r\n", head)
        self.assertNotIn(b"\r\norigin:", head.lower())

    def test_missing_socket_is_unreachable(self):
        text = self.unreachable()
        self.assertIn(f"no socket at {self.path}", text)
        self.assertIn("Run `harness start`.", text)

    def test_socket_not_private_is_unreachable(self):
        daemon = self.serve(self.upgrade)
        os.chmod(self.path, 0o666)
        with self.subTest("socket 0666"):
            self.assertIn("is not its private socket", self.unreachable())
        os.chmod(self.path, 0o600)
        os.chmod(self.folder, 0o777)
        with self.subTest("folder 0777"):
            self.assertIn("is not its private socket", self.unreachable())
        os.chmod(self.folder, 0o700)
        self.assertEqual(daemon.stop(), 0)

    def test_stale_socket_is_unreachable(self):
        stale = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        stale.bind(self.path)
        stale.close()
        os.chmod(self.path, 0o600)
        text = self.unreachable()
        self.assertIn("nothing answers at", text)
        self.assertIn(self.path, text)

    def test_refused_handshake(self):
        self.serve(refuse)
        with self.assertRaises(m.DaemonError) as caught:
            m.Daemon(self.port, machine_id="m1")
        self.assertEqual(caught.exception.code, "DAEMON_REFUSED")
        self.assertEqual(caught.exception.detail, "HTTP/1.1 401 Unauthorized")


if __name__ == "__main__":
    unittest.main()
