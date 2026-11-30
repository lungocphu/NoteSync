import React, { useEffect, useState } from 'react';
import { BookOpen, ExternalLink, Printer, X } from 'lucide-react';
import {
  decodeAndDecompressSharePayload,
  fetchSharedPayloadFromSource,
  type SharedNotePayload,
} from '../utils/shareNoteCodec';

interface SharedNoteViewerProps {
  shareHash?: string | null;
  gistId?: string | null;
  srcUrl?: string | null;
  onExitSharedMode: () => void;
}

export const SharedNoteViewer: React.FC<SharedNoteViewerProps> = ({
  shareHash,
  gistId,
  srcUrl,
  onExitSharedMode,
}) => {
  const [payload, setPayload] = useState<SharedNotePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    const load = async () => {
      try {
        const data = shareHash
          ? await decodeAndDecompressSharePayload(shareHash)
          : await fetchSharedPayloadFromSource({ gist: gistId, src: srcUrl });
        if (!cancelled) {
          setPayload(data);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [shareHash, gistId, srcUrl]);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 px-4 py-3 backdrop-blur-xs print:hidden">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-100 text-amber-700">
              <BookOpen className="h-4 w-4" />
            </div>
            <div>
              <h1 className="text-sm font-bold text-slate-900">NoteSync</h1>
              <span className="inline-block rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-bold text-blue-700">
                Shared View (Read-only)
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => window.print()}
              className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              <Printer className="h-3.5 w-3.5" />
              Print / PDF
            </button>
            <button
              type="button"
              onClick={onExitSharedMode}
              className="flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-bold text-white hover:bg-amber-600"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              My Workspace
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-4 py-6">
        {loading && (
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 shadow-xs">
            Loading shared note...
          </div>
        )}

        {error && (
          <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-700">
            <p className="font-bold">Không thể mở dữ liệu chia sẻ</p>
            <p className="mt-1 text-xs">{error}</p>
          </div>
        )}

        {payload && (
          <article className="space-y-4">
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <h2 className="text-xl font-bold text-slate-900">{payload.title || 'Shared Note'}</h2>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                {payload.created_at && (
                  <span>{new Date(payload.created_at).toLocaleString()}</span>
                )}
                <span>• {payload.entries.length} items</span>
              </div>
              {payload.tags && payload.tags.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {payload.tags.map((tag) => (
                    <span
                      key={tag}
                      className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-bold text-amber-800"
                    >
                      #{tag}
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-3">
              {payload.entries.map((entry) => (
                <div
                  key={entry.id}
                  className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs"
                >
                  <div className="border-b border-slate-100 bg-slate-50/70 px-4 py-1.5 text-[11px] font-semibold text-slate-500">
                    {entry.timestamp}
                  </div>

                  {entry.type === 'text_note' && (
                    <div className="whitespace-pre-wrap px-4 py-3 text-sm leading-relaxed text-slate-800">
                      {entry.content}
                    </div>
                  )}

                  {entry.type === 'image_note' && (
                    <div>
                      {entry.imageDataUrl ? (
                        <button
                          type="button"
                          onClick={() => setLightboxUrl(entry.imageDataUrl || null)}
                          className="block w-full bg-slate-100"
                        >
                          <img
                            src={entry.imageDataUrl}
                            alt={entry.caption || 'Shared photo'}
                            className="max-h-96 w-full object-contain"
                          />
                        </button>
                      ) : (
                        <div className="bg-slate-100 px-4 py-6 text-center text-xs text-slate-400">
                          (Ảnh không được nhúng trong link rút gọn — hãy chia sẻ qua Gist JSON để kèm ảnh HD)
                        </div>
                      )}
                      {entry.caption && (
                        <p className="border-t border-slate-100 px-4 py-2.5 text-sm text-slate-700">
                          {entry.caption}
                        </p>
                      )}
                    </div>
                  )}

                  {entry.type === 'table_note' && (
                    <div className="p-3">
                      {entry.title && (
                        <h3 className="mb-2 text-xs font-bold text-slate-800">{entry.title}</h3>
                      )}
                      <div className="overflow-x-auto rounded-lg border border-slate-200">
                        <table className="w-full border-collapse text-xs">
                          <tbody>
                            {(entry.rows || []).map((row, rIdx) => (
                              <tr
                                key={rIdx}
                                className={rIdx === 0 ? 'bg-amber-50 font-bold' : 'bg-white'}
                              >
                                {row.map((cell, cIdx) => (
                                  <td
                                    key={cIdx}
                                    className="min-w-[100px] max-w-[280px] whitespace-pre-wrap break-words border border-slate-200 px-2.5 py-1.5 align-top text-slate-800"
                                  >
                                    {cell}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </article>
        )}
      </main>

      {lightboxUrl && (
        <div
          onClick={() => setLightboxUrl(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-xs"
        >
          <button
            type="button"
            onClick={() => setLightboxUrl(null)}
            className="absolute top-4 right-4 rounded-full bg-white p-2 text-slate-800 shadow-lg"
          >
            <X className="h-5 w-5" />
          </button>
          <img
            src={lightboxUrl}
            alt="Full preview"
            className="max-h-[90vh] max-w-[92vw] rounded-xl bg-white object-contain shadow-2xl"
          />
        </div>
      )}
    </div>
  );
};
