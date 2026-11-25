"use client";

import Link from "next/link";
import { useId, useRef, useState, type FormEvent } from "react";
import {
  localErrors,
  MAX_CONTACT,
  MAX_ED,
  MAX_FILE,
  MAX_LINE,
  MAX_MESSAGE,
  MAX_URL,
  outcomeOf,
  prefillValues,
  removalBody,
  REMOVAL_TEXT as T,
  type RemovalFieldName,
  type RemovalOutcome,
  type RemovalPrefill,
  type RemovalValues,
} from "@/lib/ui/removalForm";
import styles from "./RemovalForm.module.css";

type Errors = Partial<Record<RemovalFieldName, string>>;

const FIELD_ORDER: RemovalFieldName[] = ["type", "url", "ed", "file", "line", "message", "contact"];

/**
 * The Removal_Form (Req 20): native radios, inputs and a textarea with visible labels; no account, no owner email.
 * It posts JSON to `/api/removal` only. A rejected field gets an inline error and every input stays as typed.
 * On success the thank-you replaces the form; it carries no request identifier (Req 20.4).
 */
export function RemovalForm({ prefill }: { prefill?: RemovalPrefill }) {
  const uid = useId();
  const id = (name: string) => `${uid}-${name}`;
  const [values, setValues] = useState<RemovalValues>(() => prefillValues(prefill ?? {}));
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const honeypot = useRef<HTMLInputElement | null>(null);
  const root = useRef<HTMLFormElement | null>(null);

  const set = (name: keyof RemovalValues, value: string) => {
    setValues((v) => ({ ...v, [name]: value }));
    setErrors((e) => {
      if (!(name in e)) return e;
      const { [name]: _gone, ...rest } = e;
      return rest;
    });
  };

  function focusFirst(errs: Errors) {
    const name = FIELD_ORDER.find((f) => errs[f] !== undefined);
    if (name === undefined) return;
    const el = root.current?.querySelector<HTMLElement>(`[data-field="${name}"]`);
    el?.focus();
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (sending) return;
    const local = localErrors(values);
    setFormError(null);
    if (Object.keys(local).length > 0) {
      setErrors(local);
      focusFirst(local);
      return;
    }
    setErrors({});
    setSending(true);
    let outcome: RemovalOutcome;
    try {
      const res = await fetch("/api/removal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(removalBody(values, honeypot.current?.value ?? "")),
      });
      outcome = await outcomeOf(res);
    } catch {
      outcome = await outcomeOf(null);
    }
    setSending(false);
    if (outcome.kind === "sent") setSent(true);
    else if (outcome.kind === "fields") {
      setErrors(outcome.errors);
      setFormError(null);
      focusFirst(outcome.errors);
    } else setFormError(outcome.text);
  }

  if (sent) {
    return (
      <div className={styles.thanks} role="status">
        <p>{T.thanks}</p>
        <p>
          <Link href="/">{T.home}</Link>
        </p>
      </div>
    );
  }

  const describe = (name: RemovalFieldName, hint?: boolean) => {
    const ids = [hint ? id(`${name}-hint`) : null, errors[name] ? id(`${name}-error`) : null].filter(Boolean);
    return {
      "aria-describedby": ids.length > 0 ? ids.join(" ") : undefined,
      "aria-invalid": errors[name] ? (true as const) : undefined,
      "data-field": name,
    };
  };
  const err = (name: RemovalFieldName) =>
    errors[name] ? (
      <p id={id(`${name}-error`)} className={styles.error}>
        {errors[name]}
      </p>
    ) : null;

  return (
    <form ref={root} className={styles.form} onSubmit={submit} noValidate aria-label={T.title}>
      <fieldset className={styles.group}>
        <legend className={styles.legend}>{T.typeLegend}</legend>
        <label className={styles.choice}>
          <input
            type="radio"
            name="type"
            value="remove"
            checked={values.type === "remove"}
            onChange={() => set("type", "remove")}
            {...describe("type")}
          />
          <span>{T.typeRemove}</span>
        </label>
        <label className={styles.choice}>
          <input
            type="radio"
            name="type"
            value="error"
            checked={values.type === "error"}
            onChange={() => set("type", "error")}
          />
          <span>{T.typeError}</span>
        </label>
        {err("type")}
      </fieldset>

      <div className={styles.field}>
        <label className={styles.label} htmlFor={id("url")}>
          {T.urlLabel}
        </label>
        <p id={id("url-hint")} className={styles.hint}>
          {T.urlHint}
        </p>
        <input
          id={id("url")}
          name="url"
          type="text"
          className={styles.input}
          value={values.url}
          maxLength={MAX_URL}
          autoComplete="off"
          onChange={(e) => set("url", e.target.value)}
          {...describe("url", true)}
        />
        {err("url")}
      </div>

      <fieldset className={styles.group}>
        <legend className={styles.legend}>{T.pageLegend}</legend>
        <p className={styles.hint}>{T.pageHint}</p>
        <div className={styles.triple}>
          <div className={styles.field}>
            <label className={styles.label} htmlFor={id("ed")}>
              {T.edLabel}
            </label>
            <input
              id={id("ed")}
              name="ed"
              type="text"
              className={`${styles.input} ref`}
              value={values.ed}
              maxLength={MAX_ED}
              autoComplete="off"
              onChange={(e) => set("ed", e.target.value)}
              {...describe("ed")}
            />
            {err("ed")}
          </div>
          <div className={styles.field}>
            <label className={styles.label} htmlFor={id("file")}>
              {T.fileLabel}
            </label>
            <input
              id={id("file")}
              name="file"
              type="text"
              className={`${styles.input} ref`}
              value={values.file}
              maxLength={MAX_FILE}
              autoComplete="off"
              onChange={(e) => set("file", e.target.value)}
              {...describe("file")}
            />
            {err("file")}
          </div>
          <div className={styles.field}>
            <label className={styles.label} htmlFor={id("line")}>
              {T.lineLabel}
            </label>
            <input
              id={id("line")}
              name="line"
              type="text"
              inputMode="numeric"
              className={`${styles.input} ref`}
              value={values.line}
              maxLength={MAX_LINE}
              autoComplete="off"
              onChange={(e) => set("line", e.target.value)}
              {...describe("line")}
            />
            {err("line")}
          </div>
        </div>
      </fieldset>

      <div className={styles.field}>
        <label className={styles.label} htmlFor={id("message")}>
          {T.messageLabel}
        </label>
        <p id={id("message-hint")} className={styles.hint}>
          {T.messageHint}
        </p>
        <textarea
          id={id("message")}
          name="message"
          className={`${styles.input} ${styles.textarea}`}
          value={values.message}
          maxLength={MAX_MESSAGE}
          rows={6}
          onChange={(e) => set("message", e.target.value)}
          {...describe("message", true)}
        />
        {err("message")}
      </div>

      <div className={styles.field}>
        <label className={styles.label} htmlFor={id("contact")}>
          {T.contactLabel}
        </label>
        <p id={id("contact-hint")} className={styles.hint}>
          {T.contactHint}
        </p>
        <input
          id={id("contact")}
          name="contact"
          type="text"
          className={styles.input}
          value={values.contact}
          maxLength={MAX_CONTACT}
          autoComplete="off"
          onChange={(e) => set("contact", e.target.value)}
          {...describe("contact", true)}
        />
        {err("contact")}
      </div>

      {/* The honeypot: out of sight and out of the tab order, and hidden from assistive technology. */}
      <div className="visually-hidden" aria-hidden="true" data-honeypot="">
        <label htmlFor={id("website")}>{T.honeypotLabel}</label>
        <input id={id("website")} name="website" type="text" tabIndex={-1} autoComplete="off" defaultValue="" ref={honeypot} />
      </div>

      <p className={styles.retention} data-retention="">
        {T.retention}
      </p>

      {formError && (
        <p className={styles.error} role="alert">
          {formError}
        </p>
      )}

      <div>
        <button type="submit" className={styles.submit} disabled={sending}>
          {sending ? T.sending : T.submit}
        </button>
      </div>
    </form>
  );
}
