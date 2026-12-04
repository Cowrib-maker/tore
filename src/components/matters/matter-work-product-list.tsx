import Link from "next/link";

import type { MatterWorkProductSummaryDto } from "@/application/use-cases/matters/matter-work-product-dto";
import {
  MATTER_WORK_PRODUCT_KIND_LABELS,
  MATTER_WORK_PRODUCT_STATUS_LABELS,
} from "@/components/matters/matter-work-product-labels";
import { Badge } from "@/components/ui/badge";

type Props = {
  matterId: string;
  workProducts: MatterWorkProductSummaryDto[];
};

/** "Хадгалсан дүгнэлтүүд" — saved findings of one Matter (server-rendered). */
export function MatterWorkProductList({ matterId, workProducts }: Props) {
  if (workProducts.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        Хадгалсан дүгнэлт алга. Судалгаа эсвэл AI ярианы хариултыг “Хэрэгт хадгалах” товчоор
        энд хадгална.
      </p>
    );
  }

  return (
    <ul className="divide-y divide-[#0B1F3A]/8 border-t border-[#0B1F3A]/8">
      {workProducts.map((item) => (
        <li key={item.id} className="py-3">
          <Link
            href={`/matters/${matterId}/work-products/${item.id}`}
            className="group block space-y-1"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="min-w-0 truncate text-sm font-medium text-[#0A0F14] group-hover:underline">
                {item.title}
              </p>
              <Badge variant={item.status === "REVIEWED" ? "default" : "outline"}>
                {MATTER_WORK_PRODUCT_STATUS_LABELS[item.status]}
              </Badge>
            </div>
            <p className="line-clamp-2 text-xs leading-5 text-[#3D4A57]">{item.excerpt}</p>
            <p className="text-xs text-muted-foreground">
              {MATTER_WORK_PRODUCT_KIND_LABELS[item.kind]} · {item.citationCount} эх сурвалж ·{" "}
              {item.createdAt.slice(0, 10)}
            </p>
          </Link>
        </li>
      ))}
    </ul>
  );
}
