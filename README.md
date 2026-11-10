# kb-kk — база знаний и компетенции

Снимок текущей рабочей версии: Python WSGI, PostgreSQL 15+, браузерный JavaScript.
Полный проект включает модуль компетенций и тестирования; это **не реализация всех
пунктов ТЗ**. Возможности, ограничения и API: [kb/README.md](kb/README.md).

## Быстрая локальная проверка (без БД и сервера)

Из корня репозитория, Python 3.11/3.12 и Node.js 18+:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r kb/requirements.txt
cd kb
env -u DATABASE_URL PYTHONDONTWRITEBYTECODE=1 ../.venv/bin/python -m unittest discover -s tests -v
node --experimental-vm-modules --test tests/*.test.mjs
env -u DATABASE_URL PYTHONDONTWRITEBYTECODE=1 ../.venv/bin/python -m unittest discover -s deploy/poc -p 'test_*.py' -v
```

PostgreSQL-интеграция по умолчанию пропускается. Её отдельный защищённый сценарий
описан в `kb/tests/test_pg_testing_integration.py`; нужна **новая пустая локальная
БД `kb_it_*`**. Не указывайте действующую БД. Browser smoke требует отдельного
стенда и Playwright и не входит в приведённую проверку.

## Локальный Docker HTTPS PoC

См. [инструкцию](kb/deploy/poc/README.md): подготовка уникальных секретов и TLS,
сборка, создание схемы и первого администратора выполняются **вручную**.
Ничего не разворачивается автоматически. Порт открыт только на loopback.
Это не production-конфигурация и не инструкция обновления существующей БД.

## Схема и структура

- `kb/` — приложение, статические ресурсы, тесты, поддерживаемые миграции 03–07.
- `docs/schema_conflunce_v4.sql` — полная исходная схема хоста; затем 03, 04, 05, 06, 07.
- `docs/Conflunce_TechSpec_v4_Competencies_MVP.md` — исходное ТЗ, не отчёт о готовности.
- Соседство `kb/` и `docs/` обязательно: тесты используют `../docs`.
- Старые `01_schema.sql` и `02_seed.sql` несовместимы с v4 и намеренно исключены.
- Медиа пользователей, uploads, БД, секреты, старые журналы и Git-история не включены.
- Системные Apache `apache2.conf`/`envvars` не переносятся. Примеры `kb/conf/`
  и `kb/deploy/apache-kb.conf` рассчитаны на отдельную ручную установку в `/opt/kb`
  (это каталог содержимого `kb/`, не корень экспорта); Compose их не использует.

[Происхождение и изменения упаковки](PROVENANCE.md) ·
[Ручная публикация](PUBLICATION.md) · [Проверки](VERIFICATION.md).
Лицензия не добавлена: происхождение не означает разрешения на любое использование.
