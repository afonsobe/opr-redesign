import type { ArmyList } from './types';

interface ArmyBookInfo {
  id: string;
  name: string;
  imageUrl?: string;
}

export interface ArmyCoverImage {
  url: string;
  alt: string;
}

function bookCounts(army: ArmyList): Map<string, number> {
  const counts = new Map<string, number>();
  for (const unit of Array.isArray(army.units) ? army.units : []) {
    if (unit.armyId) counts.set(unit.armyId, (counts.get(unit.armyId) ?? 0) + 1);
  }
  for (const ship of Array.isArray(army.ships) ? army.ships : []) {
    const fleetId = ship.fleetId === 'common' ? 'Xp0jnYANoRO2pFrw' : ship.fleetId;
    if (fleetId) counts.set(fleetId, (counts.get(fleetId) ?? 0) + 1);
  }
  return counts;
}

// O livro "principal" é o que tem mais unidades (ou naves).
function primaryBook(army: ArmyList, requireImage: boolean): ArmyBookInfo | undefined {
  const counts = bookCounts(army);
  return (army.armyBooks ?? [])
    .filter((book) => (requireImage ? !!book.imageUrl : !!book.name))
    .sort((a, b) => (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0))[0];
}

// Capa usada no resumo da lista: compartilhada entre o resumo das cartas e os
// cards de "Minhas listas" para que os dois lugares mostrem a mesma imagem.
export function armyCoverImage(army: ArmyList): ArmyCoverImage | undefined {
  const book = primaryBook(army, true);
  return book?.imageUrl ? { url: book.imageUrl, alt: book.name } : undefined;
}

// Nome do exército/livro correspondente à capa, também sem tradução (vem do
// Army Forge, como o nome da lista).
export function armyBookName(army: ArmyList): string | undefined {
  return primaryBook(army, false)?.name;
}
