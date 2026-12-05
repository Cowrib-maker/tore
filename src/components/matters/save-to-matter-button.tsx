"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";

type Props = {
  matterId: string;
  /** Id of the persisted ASSISTANT AIMessage — the only thing sent. */
  messageId: string;
  kind: "RESEARCH_MEMO" | "AI_ANSWER";
};

type State =
  | { type: "idle" }
  | { type: "saving" }
  | { type: "saved"; workProductId: string; created: boolean }
  | { type: "error"; message: string };

/**
 * "Хэрэгт хадгалах" — saves an AI answer to the Matter as a DRAFT work
 * product. Sends only the message id: the server copies the content and
 * citations from the database after verifying the answer belongs to this
 * Matter (see saveMatterWorkProductForActor). Saving the same answer twice
 * returns the existing finding instead of creating a duplicate.
 */
export function SaveToMatterButton({ matterId, messageId, kind }: Props) {
  const router = useRouter();
  const [state, setState] = useState<State>({ type: "idle" });

  async function save() {
    if (state.type === "saving" || state.type === "saved") return;
    setState({ type: "saving" });
    try {
      const response = await fetch(`/api/matters/${matterId}/work-products`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceMessageId: messageId, kind }),
      });
      const body = (await response.json().catch(() => null)) as
        | { error?: string; created?: boolean; workProduct?: { id?: string } }
        | null;
      if (!response.ok || !body?.workProduct?.id) {
        setState({
          type: "error",
          message: body?.error || "Хадгалахад алдаа гарлаа.",
        });
        return;
      }
      setState({
        type: "saved",
        workProductId: body.workProduct.id,
        created: Boolean(body.created),
      });
      // Server-rendered "Хадгалсан дүгнэлтүүд" list on the Matter page.
      router.refresh();
    } catch {
      setState({ type: "error", message: "Хадгалахад алдаа гарлаа." });
    }
  }

  if (state.type === "saved") {
    return (
      <p className="text-sm text-[#2F6B3A]" role="status">
        {state.created ? "Хэрэгт хадгаллаа." : "Энэ хариулт хэрэгт аль хэдийн хадгалагдсан."}{" "}
        <Link
          href={`/matters/${matterId}/work-products/${state.workProductId}`}
          className="text-[#173A66] underline underline-offset-2 hover:text-[#0B1F3A]"
        >
          Нээх →
        </Link>
      </p>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={save}
        disabled={state.type === "saving"}
      >
        {state.type === "saving" ? "Хадгалж байна…" : "Хэрэгт хадгалах"}
      </Button>
      {state.type === "error" ? (
        <p className="text-sm text-destructive" role="alert">
          {state.message}
        </p>
      ) : null}
    </div>
  );
}
