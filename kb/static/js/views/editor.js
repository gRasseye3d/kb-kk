import { state, $, el, api, navigate } from '../app.js';

export async function renderEditor(existing) {
  const { createEditor } = await import('../editor.js');
  const { renderLabelsField } = await import('../labels.js');
  
  const spaces = await api('GET', '/api/admin/spaces');
  const tree = await api('GET', '/api/tree');
  const availableSpaces = spaces.filter(s => existing ? s.id === existing.space_id : s.can_create === true);
  const canSave = existing ? existing.can_edit === true && availableSpaces.length > 0 : availableSpaces.length > 0;
  const accessMessage = existing
    ? 'Нет прав на редактирование этой статьи. Обратитесь к администратору пространства.'
    : 'Нет пространств, в которых вы можете создавать статьи. Для сохранения и отправки на модерацию попросите администратора выдать права редактора нужного пространства.';

  const labelsField = renderLabelsField(existing?.labels || []);
  const editor = createEditor(existing?.content || '', existing?.id || null);
  // Creation and moderation are separate requests. Keep the created draft's
  // identity even when submission fails, including for already-bound videos.
  let pageId = existing?.id || null, savedSpaceId = existing?.space_id || null, saving = false;

  const competencySelect = el('select', { id: 'article-competency', disabled: canSave ? null : '' });
  const competencyMessage = el('p', { role: 'status', class: 'cm-muted' });
  let activeCompetencies = [], knownCompetencies = new Map(), catalogLoaded = false, catalogBusy = false;
  const loadCompetencies = async () => {
    if (catalogBusy) return;
    catalogBusy = true;
    competencySelect.disabled = true;
    // Keep the selection, including an unavailable historical one, across reloads.
    const selected = competencySelect.value || '';
    try {
      const catalog = await api('GET', '/api/competencies/catalog');
      activeCompetencies = (catalog.competencies || []).filter(c => !c.category_id ||
        (catalog.categories || []).some(category => category.id === c.category_id));
      for (const c of activeCompetencies) knownCompetencies.set(c.id, c);
      catalogLoaded = true;
      competencyMessage.textContent = 'Для модерации нужна активная компетенция. В черновике её можно не выбирать.';
    } catch (_) {
      catalogLoaded = false;
      activeCompetencies = [];
      competencyMessage.textContent = 'Не удалось загрузить каталог. Черновик можно сохранить; перед модерацией обновите каталог.';
    }
    competencySelect.replaceChildren(el('option', { value: '' }, 'Не выбрана (только черновик)'),
      ...activeCompetencies.map(c => el('option', { value: c.id }, `${c.code} — ${c.name}`)));
    if (selected && !activeCompetencies.some(c => c.id === selected)) {
      const snapshot = selected === existing?.competency_id ? existing.competency : knownCompetencies.get(selected);
      competencySelect.append(el('option', { value: selected, disabled: '' },
        `${snapshot?.name || 'Ранее выбранная компетенция'} (${catalogLoaded ? 'неактивна' : 'каталог недоступен'})`));
    }
    competencySelect.value = selected;
    competencySelect.disabled = !canSave;
    catalogBusy = false;
  };
  if (existing?.competency_id) {
    knownCompetencies.set(existing.competency_id, existing.competency || {});
    competencySelect.append(el('option', { value: existing.competency_id }, existing.competency?.name || 'Ранее выбранная компетенция'));
    competencySelect.value = existing.competency_id;
  }
  await loadCompetencies();

  const main = $('#main');
  main.style.padding = '0';
  main.style.background = '#fff';

  // --- НАСТРОЙКИ ---
  const spacePathInput = el('select', { style: 'margin-bottom: 10px;' },
    ...availableSpaces.map(s => el('option', { value: s.id }, s.name)));
  spacePathInput.value = existing?.space_id || availableSpaces[0]?.id || '';

  // Synchronize available parents with the selected space.
  const parentSelect = el('select', {
    style: 'margin-bottom: 10px;'
  });

  const refreshParents = (preferredParent = null) => {
    const spaceId = spacePathInput.value;

    const availableParents = tree.filter(p =>
      p.space_id === spaceId &&
      p.id !== pageId
    );

    parentSelect.replaceChildren(
      el('option', { value: '' }, '— Корень пространства —'),
      ...availableParents.map(p =>
        el('option', { value: p.id }, p.title)
      )
    );

    if (preferredParent &&
        availableParents.some(p => p.id === preferredParent)) {
      parentSelect.value = preferredParent;
    } else {
      parentSelect.value = '';
    }
  };

  refreshParents(existing?.parent_id || null);

  // Do not silently remove an existing parent that is not in the tree.
  if (existing?.parent_id &&
      !tree.some(p =>
        p.id === existing.parent_id &&
        p.space_id === existing.space_id
      )) {
    parentSelect.add(
      el('option', {
        value: existing.parent_id
      }, 'Текущий родитель (недоступен в списке)')
    );
    parentSelect.value = existing.parent_id;
  }

  if (existing) {
    spacePathInput.disabled = true;
  } else {
    spacePathInput.disabled = !canSave;
    spacePathInput.addEventListener('change', () => {
      refreshParents();
    });
  }

  // --- ЛОГИКА СОХРАНЕНИЯ ---
  const save = async (isModeration = false) => {
    if (saving) return;
    if (!canSave) return alert(accessMessage);
    const spaceId = savedSpaceId || spacePathInput.value;
    if (!spaceId) return alert('Выберите пространство');
    if (!existing && !availableSpaces.some(s => s.id === spaceId)) return alert(accessMessage);
    const competencyId = competencySelect.value || null;
    const activeSelection = !catalogBusy && catalogLoaded && activeCompetencies.some(c => c.id === competencyId);
    if (isModeration && !activeSelection) {
      return alert('Для отправки на модерацию выберите активную основную компетенцию статьи.');
    }
    if (competencyId && !activeSelection && competencyId !== existing?.competency_id) {
      return alert('Выбранная компетенция больше недоступна. Обновите каталог и выберите её заново или сохраните черновик без компетенции.');
    }

    const selectedParent = parentSelect.value || null;

    if (selectedParent &&
        selectedParent !== existing?.parent_id &&
        !tree.some(p =>
          p.id === selectedParent &&
          p.space_id === spaceId &&
          p.id !== pageId
        )) {
      return alert(
        'Выбранная родительская статья не принадлежит этому пространству. ' +
        'Выберите родителя заново.'
      );
    }

    
    const payload = {
      title: titleInput.value,
      content: editor.getHTML(),
      space_id: spaceId,
      parent_id: selectedParent,
      labels: labelsField.getLabels(),
      competency_id: competencyId,
    };

    saving = true;
    let draftSaved = false, submitted = false;
    try {
      
      // 1. Сохраняем статью
      if (pageId) {
        await api('PUT', `/api/pages/${pageId}`, payload);
      } else {
        const res = await api('POST', '/api/pages', payload);
        pageId = res.id;
        savedSpaceId = spaceId;
        spacePathInput.disabled = true;
      }
      draftSaved = true;

      // 2. Если нужно на модерацию — отправляем
      if (isModeration && pageId) {
        await api('POST', `/api/moderation/submit/${pageId}`, {});
        submitted = true;
        alert('Статья отправлена на модерацию!');
      }

      // Обновляем дерево и переходим на страницу
      state.cache.tree = null;
      state.cache.spaces = null;
      const { loadTree } = await import('../app.js');
      await loadTree();
      navigate(`#/page/${pageId}`);
      
    } catch (e) {
      const message = e.code === 'article_competency_required'
        ? 'Для модерации выберите активную основную компетенцию статьи. Обновите каталог и проверьте выбор.'
        : ['Space access denied', 'Page access denied'].includes(e.message)
        ? 'Нет прав на сохранение статьи в этом пространстве. Возможно, доступ изменился. Скопируйте введённый текст перед обновлением страницы и обратитесь к администратору пространства.'
        : e.message;
      alert((draftSaved && isModeration && !submitted
        ? 'Черновик сохранён, но не отправлен на модерацию: ' : 'Ошибка сохранения: ') + message);
    } finally {
      saving = false;
    }
  };

  // --- ЭЛЕМЕНТЫ ---
  const titleInput = el('input', {
    class: 'editor-title-input',
    value: existing?.title || '',
    placeholder: 'Название статьи...',
  });

  // Модальное окно настроек
  const openSettings = () => {
    const modal = el('div', { class: 'modal-backdrop' });
    const box = el('div', { class: 'modal', style: 'max-width: 500px;' },
      el('button', { class: 'close', onclick: () => modal.remove() }, '×'),
      el('h2', {}, 'Настройки статьи'),
      el('label', {}, 'Пространство:'), spacePathInput,
      el('label', {}, 'Вложить в папку:'), parentSelect,
      el('label', {}, 'Метки:'), labelsField.node
    );
    modal.append(box);
    document.getElementById('modalRoot').append(modal);
  };

  // --- ВЕРХНЯЯ ПАНЕЛЬ ---
  const topbar = el('div', { class: 'editor-topbar' },
    el('div', { style: 'display:flex; align-items:center; gap:16px;' },
      el('button', { class: 'btn secondary', onclick: () => history.back(), style: 'padding: 6px 12px;' }, '←'),
      el('span', { style: 'color:#6b7280; font-size:14px;' }, existing ? 'Редактирование' : 'Новая статья')
    ),
    el('div', { style: 'display:flex; align-items:center; gap:16px;' },
      el('span', { style: 'color:#10b981; font-size:13px; display:flex; align-items:center; gap:4px;' }, 
        el('span', { style: 'width:8px; height:8px; background:#10b981; border-radius:50%; display:inline-block;' }), 
        'Автосохранение'
      ),
      el('button', { class: 'btn secondary', onclick: openSettings }, '⚙️ Настройки'),
      // КНОПКА НА МОДЕРАЦИЮ
      el('button', { class: 'btn', style: 'background:#10b981;', disabled: canSave ? null : '', onclick: () => save(true) }, '📤 На модерацию'),
      el('button', { class: 'btn', disabled: canSave ? null : '', onclick: () => save(false) }, 'Сохранить')
    )
  );

  // --- ОСНОВНАЯ ЧАСТЬ ---
  const editorMain = el('div', { class: 'editor-main' },
    editor.toolbar,
    titleInput,
    editor.root
  );

  // --- ПРАВАЯ ПАНЕЛЬ ---
  const countWords = () => {
    const text = editor.root.innerText || '';
    return text.trim() ? text.trim().split(/\s+/).length : 0;
  };

  const wordCountDisplay = el('div', { style: 'font-size:32px; font-weight:700; color:var(--text-main);' }, countWords());
  const wordLabel = el('div', { style: 'color:var(--text-muted); font-size:13px;' }, 'слов');

  editor.root.addEventListener('input', () => {
    wordCountDisplay.textContent = countWords();
  });

  const sidebar = el('div', { class: 'editor-sidebar' },
    el('div', { class: 'card' },
      el('label', { for: 'article-competency' }, 'Основная компетенция'), competencySelect, competencyMessage,
      el('button', { type: 'button', class: 'btn secondary', onclick: loadCompetencies }, 'Обновить каталог компетенций')
    ),
    el('div', { class: 'card' },
      el('div', { class: 'sidebar-section-title' }, '📊 Статистика'),
      el('div', { style: 'display:flex; align-items:baseline; gap:8px;' }, wordCountDisplay, wordLabel)
    ),
    el('div', { class: 'card' },
      el('div', { class: 'sidebar-section-title' }, '⚡ Быстрые действия'),
      el('div', { class: 'quick-action-btn', onclick: () => editor.insertTable() }, '📊 Вставить таблицу'),
      el('div', { class: 'quick-action-btn', onclick: () => editor.insertCode() }, '💻 Блок кода'),
      el('div', { class: 'quick-action-btn', onclick: () => editor.insertVideo() }, '🎬 Загрузить видео'),
      el('div', { class: 'quick-action-btn', onclick: () => editor.insertPDF() }, '📄 Добавить PDF')
    )
  );

  // --- СБОРКА ---
  return el('div', { style: 'display:flex; flex-direction:column; height:100%;' },
    topbar,
    !canSave && el('p', { role: 'status', style: 'padding: 12px 24px;' }, accessMessage),
    el('div', { class: 'editor-layout' },
      editorMain,
      sidebar
    )
  );
}
