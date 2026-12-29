import { Check, ExternalLink, Monitor, Smartphone } from "lucide-react";
import Image from "next/image";
import { baselineAvailability, type PlaygroundExample } from "@/lib/editor-lint";
import site from "../package.json";
import styles from "./browser-compatibility.module.css";

const dataVersion = site.dependencies["web-features"];

export function BrowserCompatibility({
  example,
  code,
}: {
  example: PlaygroundExample;
  code: string;
}) {
  const rows = example.alternative ? [example, example.alternative] : [example];
  const active = rows.find((row) => row.code === code);
  return (
    <section className={styles.root} aria-label="Browser compatibility reference">
      <div className={styles.heading}>
        <h3>Browser compatibility</h3>
        <p>
          {active
            ? active.compatibility.reason
            : "Selected example reference. Your edits are checked above."}
        </p>
      </div>
      <section className={styles.scroll} aria-label="Browser compatibility table">
        <table className={styles.table} aria-label="Browser compatibility">
          <thead>
            <tr className={styles.groups}>
              <th colSpan={2} aria-label="API and Baseline availability" />
              <th colSpan={4} scope="colgroup">
                <Monitor size={13} aria-hidden="true" /> Desktop
              </th>
              <th colSpan={3} scope="colgroup">
                <Smartphone size={13} aria-hidden="true" /> Mobile
              </th>
            </tr>
            <tr className={styles.browsers}>
              <th scope="col">API</th>
              <th scope="col">Baseline</th>
              {example.compatibility.browsers.map((browser) => (
                <th scope="col" key={browser.name}>
                  <span>
                    <Image src={browser.logo} width={17} height={17} alt="" unoptimized />
                    {browser.name}
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ compatibility, code: source }, index) => (
              <tr key={compatibility.name} data-active={source === code}>
                <th scope="row" className={styles.api}>
                  <a href={compatibility.reference}>
                    <code>{compatibility.name}</code>
                    <ExternalLink size={11} aria-hidden="true" />
                  </a>
                  <span className={styles.rowLabel}>
                    {source === code ? "In editor" : index === 0 ? "Example" : "Alternative"}
                  </span>
                </th>
                <td className={styles.availability}>
                  <span>
                    <Image
                      src={`/logos/baseline/${compatibility.status}-icon-dark.svg`}
                      width={27}
                      height={15}
                      alt=""
                      unoptimized
                    />
                    {baselineAvailability[compatibility.status]}
                  </span>
                </td>
                {compatibility.browsers.map((browser) => (
                  <td
                    key={browser.name}
                    className={browser.version === null ? styles.missing : styles.supported}
                  >
                    {browser.version === null ? (
                      <span title="No support recorded">
                        <span aria-hidden="true">None</span>
                        <span className={styles.srOnly}>No support recorded</span>
                      </span>
                    ) : (
                      <span>
                        <Check size={13} aria-hidden="true" />
                        {browser.version}
                      </span>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <div className={styles.sources}>
        <span>
          <Check size={12} aria-hidden="true" /> First supported version
        </span>
        <a href={`https://github.com/web-platform-dx/web-features/tree/v${dataVersion}`}>
          WebDX data {dataVersion} <ExternalLink size={10} aria-hidden="true" />
        </a>
        <a href="#targets">Baseline levels</a>
      </div>
    </section>
  );
}
