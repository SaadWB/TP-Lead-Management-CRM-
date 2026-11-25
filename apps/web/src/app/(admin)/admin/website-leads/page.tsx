'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

/**
 * The separate Website Leads module was removed: website leads are regular leads in
 * Global Leads and follow the same calling / follow-up process. Old bookmarks land on
 * Global Leads filtered by the "Website" source.
 */
export default function WebsiteLeadsRedirect() {
  const router = useRouter();
  useEffect(() => {
    router.replace('/admin/leads?source=Website');
  }, [router]);
  return <div className="p-8 text-center text-sm text-slate-500">Opening Global Leads…</div>;
}
