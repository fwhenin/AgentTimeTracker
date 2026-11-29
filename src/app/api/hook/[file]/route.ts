import fs from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { appUrl } from "@/lib/settings";

export const dynamic = "force-dynamic";

const FILES = new Set(["hook.mjs", "install.mjs"]);

export async function GET(_req: Request, ctx: { params: Promise<{ file: string }> }) {
  const { file } = await ctx.params;
  if (!FILES.has(file)) return NextResponse.json({ error: "not found" }, { status: 404 });
  let body = await fs.readFile(path.join(process.cwd(), "hook", file), "utf8");
  body = body.replaceAll("__ATT_SERVER_URL__", appUrl());
  return new NextResponse(body, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" } });
}
