/* links.js — переход по [[ссылкам]] и создание заметок, на которые ссылаются, но которых ещё нет. */
(function () {
  'use strict';
  const GN = window.GN;
  const Core = window.GlassCore;
  const { toast, unwrap, confirmDialog } = GN.util;
  const S = GN.state;

  /** Создаёт заметку по цели ссылки: «папка/имя» → подпапки создаются при необходимости. */
  async function createFromTarget(target, content) {
    const parts = Core.normalizeTarget(target).split('/').filter(Boolean);
    const name = parts.pop();
    const v = Core.validateNoteName(name || '');
    if (!v.ok) { toast('Нельзя создать заметку «' + target + '»: ' + v.reason, 'error'); return null; }
    try {
      const res = unwrap(await S.bridge().create({ dir: S.root, subdirs: parts, name: v.name, kind: 'file', content: content || '' }));
      await S.refresh();
      return res.rel;
    } catch (e) {
      toast('Не удалось создать заметку: ' + e.message, 'error');
      return null;
    }
  }

  /** Клик по ссылке: открыть заметку или предложить её создать. */
  async function follow(target, anchor) {
    const rel = S.resolver()(target);
    if (rel) { await GN.editor.openNote(rel, { anchor: anchor || null }); return rel; }
    const choice = await confirmDialog({
      title: 'Заметки ещё нет',
      message: 'Заметки «' + target + '» не существует. Создать её?',
      detail: 'Файл «' + Core.normalizeTarget(target) + '.md» появится в папке заметок.',
      buttons: [
        { label: 'Отмена', value: null },
        { label: 'Создать', value: 'create', kind: 'primary', autofocus: true }
      ]
    });
    if (choice !== 'create') return null;
    const created = await createFromTarget(target, '');
    if (created) await GN.editor.openNote(created, { focus: true });
    return created;
  }

  GN.links = { follow: follow, createFromTarget: createFromTarget };
})();
