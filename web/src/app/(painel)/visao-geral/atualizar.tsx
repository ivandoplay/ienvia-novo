'use client';

import { useRouter } from 'next/navigation';
import { useTransition } from 'react';

/** Atualização é manual: os indicadores não se apresentam como dados em tempo real. */
export function AtualizarVisao() {
  const router = useRouter();
  const [atualizando, iniciar] = useTransition();
  return (
    <button className="visao-atualizar" type="button" disabled={atualizando} onClick={() => iniciar(() => router.refresh())}>
      <span aria-hidden="true">↻</span> {atualizando ? 'Atualizando…' : 'Atualizar'}
    </button>
  );
}
