"use client";

import { AddressForm, type AddressInput } from "@/components/AddressForm/AddressForm";

/**
 * Home's client island: the Address_Form and its Try_Chips. A server page cannot pass a function down, so the
 * page renders this component. Until SearchApp (task 3.13) starts a Search from the submit, `onSubmit` is a no-op.
 */
export function HomeSearch({ onSubmit = noop }: { onSubmit?: (input: AddressInput) => void }) {
  return <AddressForm onSubmit={onSubmit} />;
}

function noop(): void {}
