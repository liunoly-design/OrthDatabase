import type { Response } from "express";

export const dossierId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

interface DossierFile {
  name: string;
  mime: string;
  content: Buffer;
}

export function sendDossierFile(res: Response, file: DossierFile, preview = false) {
  const filename = encodeURIComponent(file.name).replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16));
  res.set({
    "Content-Type": file.mime,
    "Content-Disposition": `${preview ? "inline" : "attachment"}; filename*=UTF-8''${filename}`,
    "Content-Security-Policy": "sandbox; default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
    "Cross-Origin-Resource-Policy": "same-origin"
  });
  res.send(file.content);
}
