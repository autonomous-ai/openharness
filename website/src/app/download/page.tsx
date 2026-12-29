"use client";

import { useEffect, useRef, useState } from "react";
import styles from "./page.module.css";
import { buildsFor } from "@/lib/desktopPlatform";
import { INSTALL_COMMAND } from "@/lib/installCommand";
import { useVisitorPlatform } from "@/lib/useVisitorPlatform";

const commands = [
  { id: "install", label: "1. Install", value: INSTALL_COMMAND },
  { id: "login", label: "2. Sign in", value: "harness login" },
  { id: "start", label: "3. Start", value: "harness start" },
] as const;

type CommandId = (typeof commands)[number]["id"];

/** Public /download page. */
export default function Page() {
  const [copied, setCopied] = useState<CommandId | null>(null);
  const [copyError, setCopyError] = useState(false);
  const reset = useRef<ReturnType<typeof setTimeout> | null>(null);
  const platform = useVisitorPlatform();

  useEffect(() => () => {
    if (reset.current) clearTimeout(reset.current);
  }, []);

  const copy = async (id: CommandId, command: string) => {
    if (reset.current) clearTimeout(reset.current);
    setCopied(null);
    setCopyError(false);
    try {
      if (!navigator.clipboard) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(command);
      setCopied(id);
      reset.current = setTimeout(() => setCopied(null), 2000);
    } catch {
      setCopyError(true);
    }
  };

  return (
    <div className={styles.page}>
      <header className={styles.bar}>
        <nav className={styles.navigation} aria-label="Harness">
          <span className={styles.brand}>Harness</span>
          <span className={styles.activeTab} aria-current="page">Downloads</span>
        </nav>
      </header>

      <main className={styles.main}>
        <div className={styles.intro}>
          <h1>Download Tim</h1>
          <p>Tim is Harness&apos;s desktop app.</p>
        </div>

        <div className={styles.workspace}>
          <section className={styles.section} aria-labelledby="desktop-heading">
            <header className={styles.sectionHeader}>
              <h2 id="desktop-heading">Desktop app</h2>
            </header>
            <div className={styles.sectionBody}>
              <p className={styles.description}>One workspace for all your agents and machines. Installs the CLI for you.</p>
              <div className={styles.downloads}>
                {buildsFor(platform).map(({ id, name, detail, href }) => {
                  // Any Mac marks macOS (both builds run on either CPU), any Windows the one installer for
                  // both of its CPUs; a Linux CPU nobody named marks neither.
                  const suggested = id === platform || (id === "windows" && platform === "windows-arm64");
                  return (
                    <a className={suggested ? `${styles.download} ${styles.suggested}` : styles.download} href={href} key={href}>
                      <span className={styles.platform}>{name}</span>
                      <span className={styles.platformDetail}>{suggested ? `${detail} · this computer` : detail}</span>
                      <span className={styles.downloadAction}>[ Download ]</span>
                    </a>
                  );
                })}
              </div>
              <p className={styles.note}>
                Signed and notarized on macOS.<br />
                On Linux, make the file executable, then open it.<br />
                Tim keeps itself up to date.
              </p>
            </div>
          </section>

          <section className={styles.section} aria-labelledby="cli-heading">
            <header className={styles.sectionHeader}>
              <h2 id="cli-heading">Or the CLI alone</h2>
            </header>
            <div className={styles.sectionBody}>
              <p className={styles.description}>For your terminal. macOS and Linux.</p>
              <ol className={styles.commands}>
                {commands.map(({ id, label, value }) => (
                  <li className={styles.command} key={id}>
                    <div className={styles.commandHeader}>
                      <span>{label}</span>
                      <button
                        type="button"
                        className={styles.copy}
                        aria-label={`Copy ${label.toLowerCase()}`}
                        onClick={() => void copy(id, value)}
                      >
                        {copied === id ? "[ Copied ]" : "[ Copy ]"}
                      </button>
                    </div>
                    <code className={styles.commandValue} title={value}>{value}</code>
                  </li>
                ))}
              </ol>
              <p className={styles.note} role="status" aria-live="polite">
                {copyError
                  ? "Couldn't copy. Select the command and copy it manually."
                  : copied
                    ? "Command copied. Paste it into your terminal."
                    : "Sign-in opens your browser."}
              </p>
            </div>
          </section>
        </div>

        <footer className={styles.footer}>
          Same agents. Same workspace. Desktop, phone, or terminal.
        </footer>
      </main>
    </div>
  );
}
