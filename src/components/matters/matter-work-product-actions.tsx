"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import type { MatterWorkProductStatus } from "@/domain/entities/matter-work-product";
import { matterWorkProductTransitionLabel } from "@/components/matters/matter-work-product-labels";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Props = {
  matterId: string;
  workProductId: string;
  title: string;
  status: MatterWorkProductStatus;
  allowedTransitions: MatterWorkProductStatus[];
  titleMaxLength: number;
};

/**
 * Rename + fixed status transitions for one work product. The server
 * (updateMatterWorkProductForActor) is the authority on which transitions
 * are allowed; the buttons shown here are just its `allowedTransitions`.
 */
export function MatterWorkProductActions({
  matterId,
  workProductId,
  title,
  status,
  allowedTransitions,
  titleMaxLength,
}: Props) {
  const router = useRouter();
  const [draftTitle, setDraftTitle] = useState(title);
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function patch(body: { title?: string; status?: MatterWorkProductStatus }) {
    setPending(true);
    setError("");
    try {
      const response = await fetch(
        `/api/matters/${matterId}/work-products/${workProductId}`,
        {
          method: "PATCH",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      const data = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) {
        setError(data?.error || "Хадгалахад алдаа гарлаа.");
        return false;
      }
      router.refresh();
      return true;
    } catch {
      setError("Хадгалахад алдаа гарлаа.");
      return false;
    } finally {
      setPending(false);
    }
  }

  async function handleRename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = draftTitle.trim();
    if (!next || pending) return;
    if (await patch({ title: next })) {
      setEditing(false);
    }
  }

  return (
    <div className="space-y-3">
      {editing ? (
        <form onSubmit={handleRename} className="flex flex-wrap items-center gap-2">
          <Input
            value={draftTitle}
            onChange={(event) => setDraftTitle(event.target.value)}
            maxLength={titleMaxLength}
            aria-label="Гарчиг"
            className="min-w-0 flex-1"
            disabled={pending}
            autoFocus
          />
          <Button type="submit" size="sm" disabled={pending || !draftTitle.trim()}>
            Хадгалах
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={() => {
              setDraftTitle(title);
              setEditing(false);
              setError("");
            }}
          >
            Болих
          </Button>
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {status !== "ARCHIVED" ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => setEditing(true)}
            >
              Нэр өөрчлөх
            </Button>
          ) : null}
          {allowedTransitions.map((to) => (
            <Button
              key={to}
              type="button"
              size="sm"
              variant={to === "REVIEWED" ? "default" : "outline"}
              disabled={pending}
              onClick={() => void patch({ status: to })}
            >
              {matterWorkProductTransitionLabel(status, to)}
            </Button>
          ))}
        </div>
      )}
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
