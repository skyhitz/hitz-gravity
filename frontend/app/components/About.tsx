/**
 * About — the written part of the home page: what HITZ Protocol is, how the
 * loop works, the facts someone checks first, and the questions people ask.
 *
 * A server component, rendered below the Trade tab on the home page and at
 * /trade/ (app/(app)/(tabs)/page.tsx and trade/page.tsx). The app above it is a tool: on its own it tells a first-time
 * visitor, a search engine or an AI system reading the HTML almost nothing.
 * This is where the page says what it is, in text that is in the HTML and
 * costs no JavaScript. The page's h1 is here.
 *
 * Every statement restates the whitepaper (WHITEPAPER.md). The text is in
 * lib/about.ts, where a build script can read it too; the questions come from
 * lib/faq.ts, which also feeds the FAQPage structured data.
 *
 * House style: no em-dashes. Use commas or periods.
 */

import type { ReactNode } from "react";
import Link from "next/link";
import { ABOUT_CARDS, ABOUT_LEDE, ABOUT_LINKS, KEY_FACTS, LOOP_CLOSING, LOOP_STEPS, type RichText } from "../lib/about";
import { FAQS } from "../lib/faq";
import { PROTOCOL_NAME, TAGLINE, explorerContract } from "../lib/site";

/** A contract address, linked to its page on Stellar Expert. */
function Contract({ id }: { id: string }) {
  return (
    <a className="mono about-address" href={explorerContract(id)} target="_blank" rel="noopener noreferrer">
      {id}
    </a>
  );
}

/** The text with each hyphenated word kept on one line: "protocol-owned" never breaks at its hyphen. */
function Unbroken({ text }: { text: string }) {
  return (
    <>
      {text.split(" ").map((word, i) => (
        <span key={i}>
          {i > 0 && " "}
          {word.includes("-") ? <span style={{ whiteSpace: "nowrap" }}>{word}</span> : word}
        </span>
      ))}
    </>
  );
}

/** Site paths go through the router; the API and other sites are plain links. */
function MoreLink({ href, newTab, children }: { href: string; newTab?: boolean; children: ReactNode }) {
  if (newTab) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    );
  }
  const isPage = href.startsWith("/") && !href.startsWith("/api/");
  return isPage ? <Link href={href}>{children}</Link> : <a href={href}>{children}</a>;
}

/** Text with its links. */
function Rich({ text }: { text: RichText }) {
  return (
    <>
      {text.map((part, i) =>
        typeof part === "string" ? (
          part
        ) : (
          <MoreLink key={i} href={part.href}>
            {part.label}
          </MoreLink>
        )
      )}
    </>
  );
}

export default function About() {
  return (
    <section className="about" aria-labelledby="about-title">
      <p className="section-label">About</p>
      <h1 id="about-title">
        {PROTOCOL_NAME}: <Unbroken text={`${TAGLINE.charAt(0).toLowerCase()}${TAGLINE.slice(1)}`} />
      </h1>
      <p className="lede">{ABOUT_LEDE}</p>

      <div className="about-grid">
        {ABOUT_CARDS.map((card) => (
          <article key={card.title} className="about-card">
            <h2>{card.title}</h2>
            <p>{card.text}</p>
          </article>
        ))}
      </div>

      {/* Side by side on a wide screen (globals.css, .about-cols). */}
      <div className="about-cols">
        <div>
          <h2 id="how-it-works">How the loop works</h2>
          <ol className="about-steps">
            {LOOP_STEPS.map((step) => (
              <li key={step.title}>
                <strong>{step.title}</strong> {step.text}
              </li>
            ))}
          </ol>
          <p>
            <Rich text={LOOP_CLOSING} />
          </p>
        </div>
        <div>
          <h2 id="facts">Key facts</h2>
          <dl className="about-facts">
            {KEY_FACTS.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{typeof value === "string" ? value : <Contract id={value.contract} />}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>

      <h2 id="questions">Questions</h2>
      <div className="faq">
        {FAQS.map((faq) => (
          <details key={faq.id} id={faq.id}>
            <summary>{faq.question}</summary>
            <p>
              {faq.answer}
              {faq.more && (
                <>
                  {" "}
                  <MoreLink href={faq.more.href}>{faq.more.label} →</MoreLink>
                </>
              )}
            </p>
          </details>
        ))}
      </div>

      <nav className="about-links" aria-label={`More about ${PROTOCOL_NAME}`}>
        {ABOUT_LINKS.map((link) => (
          <MoreLink key={link.label} href={link.href} newTab={link.newTab}>
            {link.label}
          </MoreLink>
        ))}
      </nav>
    </section>
  );
}
