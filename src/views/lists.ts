import { armyBookName, armyCoverImage } from '../army-image';
import type { SavedList } from '../db';
import { getLang, t } from '../i18n';

export interface ListsViewCallbacks {
  onLoad: (saved: SavedList) => void;
  onRefresh: (saved: SavedList) => Promise<void>;
  onRefreshAll: (
    lists: SavedList[],
    onProgress?: (done: number, total: number) => void,
  ) => Promise<void>;
  onDelete: (saved: SavedList) => Promise<void>;
}

function timeAgo(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return t('lists.unknown');

  const seconds = Math.floor((Date.now() - then) / 1000);
  if (seconds < 60) return t('lists.justNow');

  // O próprio navegador escreve "3 hours ago" / "há 3 horas".
  const rtf = new Intl.RelativeTimeFormat(getLang(), { numeric: 'always' });
  const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [
    ['year', 31536000],
    ['month', 2592000],
    ['day', 86400],
    ['hour', 3600],
    ['minute', 60],
  ];

  for (const [unit, secs] of units) {
    const value = Math.floor(seconds / secs);
    if (value >= 1) return rtf.format(-value, unit);
  }
  return t('lists.justNow');
}

function createButton(label: string, className: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = label;
  return button;
}

// Official system names are intentionally identical in English and pt-BR.
function fullSystemName(system: string): string {
  const key = system.trim().toLowerCase();
  const names: Record<string, string> = {
    gf: 'Grimdark Future',
    'grimdark-future': 'Grimdark Future',
    'grimdark future': 'Grimdark Future',
    gff: 'Grimdark Future: Firefight',
    'grimdark-future-firefight': 'Grimdark Future: Firefight',
    'grimdark future: firefight': 'Grimdark Future: Firefight',
    aof: 'Age of Fantasy',
    'age-of-fantasy': 'Age of Fantasy',
    'age of fantasy': 'Age of Fantasy',
    aofs: 'Age of Fantasy: Skirmish',
    'age-of-fantasy-skirmish': 'Age of Fantasy: Skirmish',
    'age of fantasy: skirmish': 'Age of Fantasy: Skirmish',
    aofr: 'Age of Fantasy: Regiments',
    'age-of-fantasy-regiments': 'Age of Fantasy: Regiments',
    'age of fantasy: regiments': 'Age of Fantasy: Regiments',
    wf: 'Grimdark Future: Warfleets',
    gfw: 'Grimdark Future: Warfleets',
    gfwf: 'Grimdark Future: Warfleets',
    ftl: 'Grimdark Future: Warfleets',
    warfleets: 'Grimdark Future: Warfleets',
    'grimdark-future-warfleets': 'Grimdark Future: Warfleets',
    'grimdark-future-warfleets2': 'Grimdark Future: Warfleets',
    'grimdark future: warfleets': 'Grimdark Future: Warfleets',
  };
  return names[key] ?? (system.trim() || t('lists.unknown'));
}

// Sigla oficial do sistema, mostrada antes do nome do exército (ex.: "GF").
function systemAbbreviation(system: string): string {
  const full = fullSystemName(system);
  const abbreviations: Record<string, string> = {
    'Grimdark Future': 'GF',
    'Grimdark Future: Firefight': 'GFF',
    'Grimdark Future: Warfleets': 'GFWF',
    'Age of Fantasy': 'AoF',
    'Age of Fantasy: Skirmish': 'AoFS',
    'Age of Fantasy: Regiments': 'AoFR',
  };
  return abbreviations[full] ?? '';
}

function listDisplayName(saved: SavedList): string {
  return saved.name || t('lists.unnamed');
}

// Mesma capa usada no resumo das cartas (livro com mais unidades/naves).
function createCoverImage(saved: SavedList): HTMLImageElement | undefined {
  const cover = armyCoverImage(saved.payload);
  if (!cover) return undefined;

  const image = document.createElement('img');
  image.className = 'saved-list-image';
  image.src = cover.url;
  image.alt = cover.alt;
  image.loading = 'lazy';
  image.decoding = 'async';
  image.referrerPolicy = 'no-referrer';
  image.addEventListener('error', () => image.remove(), { once: true });
  return image;
}

function createListItem(
  saved: SavedList,
  cb: ListsViewCallbacks,
  refreshButtons: Set<HTMLButtonElement>,
): HTMLDivElement {
  const item = document.createElement('div');
  item.className = 'saved-list';

  const cover = createCoverImage(saved);
  if (cover) item.append(cover);

  const info = document.createElement('div');
  info.className = 'saved-list-info';

  const name = document.createElement('div');
  name.className = 'saved-list-name';
  name.textContent = listDisplayName(saved);

  // Nome do exército/livro da mesma capa, antes dos pontos.
  const bookName = armyBookName(saved.payload);
  const abbreviation = systemAbbreviation(saved.payload.gameSystemSlug || saved.gameSystem);
  const armyName = bookName && abbreviation ? `${abbreviation} - ${bookName}` : bookName;
  const army = armyName
    ? Object.assign(document.createElement('div'), {
        className: 'saved-list-army',
        textContent: armyName,
      })
    : undefined;

  const meta = document.createElement('div');
  meta.className = 'saved-list-meta';
  meta.textContent = `${saved.listPoints} / ${saved.pointsLimit} pts`;

  const when = document.createElement('div');
  when.className = 'saved-list-when';
  when.textContent = t('lists.updated', { when: timeAgo(saved.updatedAt) });

  info.append(name);
  if (army) info.append(army);
  info.append(meta, when);

  const actions = document.createElement('div');
  actions.className = 'saved-list-actions';

  const loadButton = createButton(t('lists.load'), 'saved-list-btn');
  loadButton.title = t('lists.loadTitle');
  loadButton.addEventListener('click', () => cb.onLoad(saved));

  const refreshButton = createButton(t('lists.refresh'), 'saved-list-btn');
  refreshButton.title = t('lists.refreshTitle');
  refreshButtons.add(refreshButton);
  refreshButton.addEventListener('click', () => {
    refreshButton.disabled = true;
    refreshButton.textContent = t('lists.refreshing');
    void cb.onRefresh(saved).finally(() => {
      refreshButton.disabled = false;
      refreshButton.textContent = t('lists.refresh');
    });
  });

  const deleteButton = createButton(t('lists.delete'), 'saved-list-btn saved-list-btn--danger');
  deleteButton.title = t('lists.deleteTitle');
  deleteButton.addEventListener('click', () => {
    if (!window.confirm(t('lists.confirmDelete', { name: saved.name || t('lists.thisList') }))) {
      return;
    }
    deleteButton.disabled = true;
    void cb.onDelete(saved);
  });

  actions.append(loadButton, refreshButton, deleteButton);
  item.append(info, actions);
  return item;
}

export function renderListsView(
  container: HTMLElement,
  lists: SavedList[],
  cb: ListsViewCallbacks,
): void {
  container.replaceChildren();

  const title = document.createElement('h1');
  title.className = 'view-title';
  title.textContent = t('lists.title');
  container.append(title);

  if (lists.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'view-placeholder';
    empty.textContent = t('lists.empty');
    container.append(empty);
    return;
  }

  const refreshButtons = new Set<HTMLButtonElement>();

  const toolbar = document.createElement('div');
  toolbar.className = 'saved-list-toolbar';
  const refreshAllButton = createButton(
    t('lists.refreshAll'),
    'saved-list-btn saved-list-btn--all',
  );
  refreshAllButton.title = t('lists.refreshAllTitle');
  const refreshAllStatus = document.createElement('span');
  refreshAllStatus.className = 'saved-list-refresh-status';
  refreshAllStatus.setAttribute('role', 'status');
  refreshAllStatus.setAttribute('aria-live', 'polite');

  refreshAllButton.addEventListener('click', () => {
    refreshAllButton.disabled = true;
    refreshAllButton.textContent = t('lists.refreshingAll');
    for (const button of refreshButtons) button.disabled = true;

    void cb
      .onRefreshAll(lists, (done, total) => {
        refreshAllStatus.textContent = t('lists.refreshAllProgress', { done, total });
      })
      .catch((error) => {
        console.error('Failed to refresh all lists:', error);
        window.alert(t('msg.refreshError'));
      })
      .finally(() => {
        refreshAllButton.disabled = false;
        refreshAllButton.textContent = t('lists.refreshAll');
        refreshAllStatus.textContent = '';
        for (const button of refreshButtons) button.disabled = false;
      });
  });

  toolbar.append(refreshAllButton, refreshAllStatus);
  container.append(toolbar);

  const groups = new Map<string, SavedList[]>();
  for (const saved of lists) {
    const system = fullSystemName(saved.payload.gameSystemSlug || saved.gameSystem);
    const group = groups.get(system) ?? [];
    group.push(saved);
    groups.set(system, group);
  }

  const collator = new Intl.Collator(getLang(), { sensitivity: 'base', numeric: true });

  const listEl = document.createElement('div');
  listEl.className = 'saved-list-groups';
  for (const [system, systemLists] of [...groups.entries()].sort(([a], [b]) => collator.compare(a, b))) {
    const section = document.createElement('section');
    section.className = 'saved-list-group';

    const heading = document.createElement('h2');
    heading.className = 'saved-list-system';
    heading.textContent = system;

    const groupList = document.createElement('div');
    groupList.className = 'saved-lists';
    const sortedLists = [...systemLists].sort((a, b) =>
      collator.compare(listDisplayName(a), listDisplayName(b)),
    );
    for (const saved of sortedLists) {
      groupList.append(createListItem(saved, cb, refreshButtons));
    }

    section.append(heading, groupList);
    listEl.append(section);
  }
  container.append(listEl);
}
