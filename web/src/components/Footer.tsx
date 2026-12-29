import { AppLink as Link } from "./AppLink";
import { isDesktopShell } from "../lib/desktop-navigation";
import { DOCUMENTATION_URL } from "../lib/tutorial-links";
import { BLOG_URL } from "../lib/blog-links";
import { DIAGNOSTIC_SUPPORT_EMAIL } from "../lib/diagnostics";
import { T } from "gt-react";
import { css, cx } from "../../styled-system/css";

export function Footer() {
  return (
    <footer className="foot">
      <div className="wrap">
        <div className="foot-grid">
          <div className="foot-brand">
			<img src="/brand/logo-lockup-compact.avif" alt="Keating" />
            <p>
              <T>An AI tutor for what you keep looking up, and for the code and papers you have to read.</T>
            </p>
          </div>
          <div className="foot-col">
            <h5 aria-level={2}><T>Product</T></h5>
            <ul>
              <li>
                <Link to="/chat"><T>Open Keating</T></Link>
              </li>
              <li>
                <Link to="/code"><T>Codebases</T></Link>
              </li>
              <li>
                <Link to="/papers"><T>Papers</T></Link>
              </li>
              <li>
                <Link to="/courses"><T>Courses</T></Link>
              </li>
              <li>
                <Link to="/live"><T>Live sessions</T></Link>
              </li>
              <li>
                <Link to="/download"><T>Download</T></Link>
              </li>
              <li>
                <Link to="/pricing"><T>Pricing</T></Link>
              </li>
            </ul>
          </div>
          <div className="foot-col">
            <h5 aria-level={2}><T>Resources</T></h5>
            <ul>
              <li>
                <Link to={DOCUMENTATION_URL}><T>Documentation</T></Link>
              </li>
              <li>
                <Link to={BLOG_URL}><T>Blog</T></Link>
              </li>
              <li>
                <Link to="/paper"><T>Research paper</T></Link>
              </li>
              <li>
                <Link to="/bench"><T>Bench</T></Link>
              </li>
              <li>
                <Link to="/usage"><T>Usage</T></Link>
              </li>
              <li>
                <a href={`mailto:${DIAGNOSTIC_SUPPORT_EMAIL}`}><T>Support</T></a>
              </li>
              <li>
                <a
                  href="https://github.com/Diogenesoftoronto/keating/blob/main/CHANGELOG.md"
                  target="_blank"
                  rel="noreferrer"
                >
                  Changelog
                </a>
              </li>
            </ul>
          </div>
          <div className="foot-col">
            <h5 aria-level={2}><T>Source</T></h5>
            <ul>
              <li>
                <a
                  href="https://github.com/Diogenesoftoronto/keating"
                  target="_blank"
                  rel="noreferrer"
                >
                  GitHub
                </a>
              </li>
              <li>
                <a
                  href="https://github.com/Diogenesoftoronto/keating/blob/main/LICENSE"
                  target="_blank"
                  rel="noreferrer"
                >
                  License
                </a>
              </li>
              <li>
                <a href="https://keating.help">keating.help</a>
              </li>
            </ul>
          </div>
        </div>
        <div className="foot-base">
          <span>
            © 2026 Keating · v{import.meta.env.APP_VERSION} ·{" "}
            <a
              href="https://www.mozilla.org/en-US/MPL/2.0/"
              target="_blank"
              rel="noreferrer"
            >
              MPL 2.0
            </a>
          </span>
          <span className="foot-legal-links" aria-label="Legal links">
            <Link to="/terms"><T>Terms of Service</T></Link>
            <span aria-hidden="true">//</span>
            <Link to="/privacy"><T>Privacy Policy</T></Link>
          </span>
        </div>
      </div>
    </footer>
  );
}

export function SimpleFooter() {
  return (
    <footer
      className={css({
        paddingBlock: "2rem",
        paddingInline: "1.5rem",
        borderTop: "2px solid var(--border)"
      })}
    >
      <div
        className={cx(
          "font-terminal",
          css({
            maxWidth: "72rem",
            marginInline: "auto",
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "center",
            columnGap: "0.75rem",
            rowGap: "0.5rem",
            textAlign: "center",
            color: "color-mix(in srgb, var(--foreground) 60%, transparent)"
          })
        )}
      >
        <Link
          to={isDesktopShell() ? "/chat" : "/"}
          className={css({
            transition: "color 0.15s ease",
            _hover: { color: "#d5604b" }
          })}
        >
          {isDesktopShell() ? "[BACK_TO_CHAT]" : "[BACK_TO_HOME]"}
        </Link>
        <span aria-hidden="true">//</span>
        <Link
          to="/terms"
          className={css({
            transition: "color 0.15s ease",
            _hover: { color: "#d5604b" }
          })}
        >
          Terms of Service
        </Link>
        <span aria-hidden="true">//</span>
        <Link
          to="/privacy"
          className={css({
            transition: "color 0.15s ease",
            _hover: { color: "#d5604b" }
          })}
        >
          Privacy Policy
        </Link>
        <span aria-hidden="true">//</span>
        <a
          href={`mailto:${DIAGNOSTIC_SUPPORT_EMAIL}`}
          className={css({
            transition: "color 0.15s ease",
            _hover: { color: "#d5604b" }
          })}
        >
          Support
        </a>
      </div>
    </footer>
  );
}
