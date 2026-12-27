# VEK GAMES ONLINE — архитектура и этапы внедрения

## Принятое направление
- Один постоянный общий мир; убежище, персонаж и личная история принадлежат игроку.
- PvE и PvP. PvP включается только после переноса расчётов боя и проверки экипировки на сервер.
- Telegram Mini App — основной клиент. Telegram-бот только открывает Mini App.
- Базовая инфраструктура: Cloudflare Workers + D1; Durable Objects добавляются для realtime-каналов по мере необходимости.

## Компоненты
1. Mini App (site/) — визуализация и ввод действий. Данные браузера не считаются доверенными.
2. Online API (workers/api/) — проверка Telegram initData, сессии и игровые команды.
3. D1 — идентичность, серверные сохранения, общие события, гильдии и торговые лоты.
4. Durable Objects — постоянные realtime-комнаты отрядного чата; realtime-синхронизация совместных экспедиций остаётся следующим этапом.
5. GitHub Actions — проверки Worker и браузерной совместимости.

## Реализовано
- HMAC-проверка Telegram.WebApp.initData и срока auth_date.
- Аккаунты по Telegram ID и bearer-сессии; в D1 хранится только SHA-256 токена.
- Первый авторизованный запрос `/api/player/me` создаёт серверный стартовый snapshot через `INSERT OR IGNORE`.
- Начальные характеристики, ресурсы и предметы определяются Worker; клиентский snapshot не принимается.
- `/api/player/me` возвращает облачный snapshot и revision.
- Маршруты `/api/player/migrate` и `/api/player/import-local` удалены. Старый `vek-demo-save` не импортируется.
- Клиентская кнопка импорта и логика чтения/отправки legacy-сохранения удалены.
- D1-схема и Worker предусматривают общий мир, региональные события, рынок игроков, друзей, отряды, совместные вылазки и PvP. Фактическая доступность этих функций в production зависит от создания и миграции D1 и развёртывания Worker.

## Граница безопасности
Основные игровые операции подключены к Worker: серверные экспедиции и события, PvE-бой и боссы, экипировка, артефакты, лечение, крафт, магазин, убежище, персонал, классы, навыки, цели, сюжет, общий рынок, друзья, отряды и совместные вылазки. PvP-дуэли и рейтинг добавлены в отдельной feature-ветке. До production-релиза остаются полный аудит всех игровых переходов, конкурентных сценариев и миграций на реальной D1.

Основные игровые команды (экипировка, крафт, покупки, лечение, навыки, класс, сюжет, цели, экспедиции и бой) имеют серверные endpoints и подключены к игровому UI. Следующий этап — сквозной аудит всех действий и конкурентных сценариев, завершение PvP-наград/лечения/отступления и realtime-синхронизация совместных вылазок. Сервер рассчитывает RNG, урон, стоимость, награды и лимиты; клиент передаёт только намерение.

## Сохранения
- Старый ключ `vek-demo-save` не является источником серверного прогресса и не импортируется.
- Новые персонажи создаются только на стороне Worker; повторный запрос не сбрасывает существующее облачное сохранение.
- `schemaVersion 1` хранит серверный snapshot в D1.
- После Telegram-авторизации игровой UI заменяет стартовые значения серверным snapshot. В production `vek-demo-save` не читается и локальные изменения не записываются; чтение/запись этого ключа разрешены только явному Playwright test harness.
- Выбор класса и прокачка навыков в Telegram Mini App отправляются на сервер с текущей revision; локальные значения не используются как источник этих операций.
- Основные игровые действия имеют серверные endpoints и подключены к Telegram UI. Перед релизом требуется сквозная проверка каждого действия, повторных запросов, устаревших revision, сетевых ошибок и параллельных операций.
- Добавлен серверный `POST /api/player/skills/upgrade`: сервер проверяет allowlist навыков, стоимость, prerequisites, лимит уровня 5 и ожидаемую revision; клиент не может прислать произвольные очки или уровень навыка.
- Кнопки дерева навыков подключены к endpoint в Telegram Mini App. В production доступ к игре вне Telegram закрыт; локальный режим разрешён только в тестовом harness и не является игровым источником прогресса.
- Добавлен `POST /api/player/class/select`: сервер проверяет класс по allowlist, сохраняет выбор, соблюдает 24-часовой cooldown и сохраняет долю текущего здоровья при смене класса. В Telegram Mini App выбор класса подключён к этому endpoint.

## Авторизация в браузере и Mini App

- Telegram Mini App продолжает использовать подписанный `Telegram.WebApp.initData`.
- Обычный браузер использует Telegram Login Widget; Worker проверяет HMAC-подпись, `auth_date` (не старше 10 минут) и создаёт ту же серверную сессию.
- Для браузерного входа владелец бота должен один раз привязать домен сайта в @BotFather командой `/setdomain`: `vek-games-bot.kasstra666.workers.dev`.
- Оба способа входа используют один D1-профиль; локальные сохранения не переносятся и не становятся источником прогресса.

## Развёртывание

### Уже подготовлено
- Production D1 `vek-games-online` создана; ID в `wrangler.toml`: `171f7e18-e575-439b-8ac6-e190680a233e`.
- Отдельная Preview D1 создана; ID: `d76fa083-45a0-4379-8cc4-74b64873bc61`.
- Production origin указан в `ALLOWED_ORIGINS`.
- В GitHub Actions repository secrets добавлены `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` и `BOT_TOKEN`. Отдельный секрет `D1_DATABASE_ID` не требуется: production ID берётся из `wrangler.toml`.
- API Worker называется `vek-games-online-api`; сайт Worker проксирует `/api/*` к нему через Service Binding `API`.

### Порядок выпуска
1. Сначала завершить проверки текущего интеграционного PR #51 (`visual/combat-creature-atlas`) и отдельно принять решение о его слиянии в `main`.
2. Открыть GitHub Actions → `Deploy VEK GAMES online stack`.
3. Выбрать ветку `main`, установить `confirm_production = true` и запустить workflow только после финальной проверки.
4. Workflow проверяет три секрета, применяет ожидающие D1 migrations к production D1, устанавливает `BOT_TOKEN` как Worker secret, разворачивает API Worker, затем сайт-шлюз.
5. После успешного workflow отдельно проверить Telegram Mini App, браузерную авторизацию, API, сохранение персонажа, PvE/PvP и чат.

Workflow намеренно не запускается автоматически и требует явного подтверждения production. До его успешного завершения нельзя считать общий мир опубликованным. Не запускать команды с удалением таблиц или сбросом базы. Bot token хранится только в GitHub Actions secret и Worker secret, не в клиентском коде.

## Серверный боевой цикл
- `POST /api/expeditions/start` создаёт серверную экспедицию и выбирает encounter.
- `GET /api/expeditions/active` восстанавливает активную экспедицию.
- `POST /api/expeditions/action` принимает только идентификатор хода, ожидаемую последовательность и разрешённое действие.
- Сервер сохраняет состояние боя и выдаёт награды один раз; повторный `actionId` идемпотентен.
- Четыре сюжетных босса, серверные фазы, серверные награды с уникальными артефактами и продвижение сюжетной кампании рассчитываются Worker; браузерный E2E проверяет запуск и победу через облачный API. Активные способности редких и выше артефактов также рассчитываются Worker и описаны в разделе серверных способностей артефактов.

## Этапы и фактический статус
A — аккаунты и чистый старт: серверная Telegram-авторизация, сессии и создание персонажа реализованы; импорт локальных сохранений отключён.
B — облачный прогресс: серверные сохранения и основные игровые команды реализованы; требуется полный регрессионный аудит всех действий и сетевых конфликтов.
C — постоянный мир: общие региональные состояния и события реализованы; репутация фракций и публичные контракты остаются будущими задачами.
D — социальные системы: профили, друзья, отряды, совместные экспедиции и постоянный realtime-чат отряда реализованы в интеграционной ветке; realtime-синхронизация совместных экспедиций ещё требует отдельной работы.
E — экономика и PvP: серверный рынок, рейтинговые дуэли и подбор соперников реализованы в интеграционной ветке; PvP-награды XP/валютой, лечение, отступление и полноценные PvP-зоны остаются будущими задачами.

**Состояние выпуска (27 декабря 2026):** текущая интеграционная ветка `visual/combat-creature-atlas`, PR #51 открыт и не объединён с `main`. Последний проверяемый коммит `1ccd9f72ea43027cb8acc0feada8740a06af9b84`; GitHub Actions run #360 ожидает запуска. Production D1 migrations и Worker deploy не запускались.

## Текущие ограничения (26 декабря 2026)
Production D1, Cloudflare account/API credentials и GitHub Actions secrets подготовлены. Однако миграции новой интеграционной ветки ещё не применены к production, API Worker и сайт-шлюз не развернуты из этой ветки, а PR #51 не объединён с `main`. Поэтому текущий публичный сайт ещё нельзя считать переведённым на новую онлайн-сборку. До подтверждённого production workflow не сбрасывать и не изменять данные production D1. Для входа с обычного браузера дополнительно требуется привязать домен сайта к Telegram Login Widget через @BotFather `/setdomain`.

## Чистый старт
- Старый локальный прогресс не переносится ни автоматически, ни по кнопке.
- Начальные параметры и ресурсы выдаёт Worker при первом запросе `/api/player/me`.
- Повторная регистрация не перезаписывает существующее облачное сохранение.
- Пока все игровые команды не перенесены на сервер, клиентский игровой цикл нельзя считать защищённым от подмены.

## Экипировка через сервер

- `POST /api/player/gear` выполняет экипировку и снятие предмета только при наличии предмета в серверном инвентаре.
- Сервер определяет допустимый слот по allowlist предметов, возвращает заменённое снаряжение в инвентарь и ограничивает здоровье новым максимумом.
- Telegram UI обновляет экипировку и инвентарь из серверного snapshot; локальный fallback существует только в тестовом harness.
- Каждая операция проверяет числовую cloud revision и атомарно увеличивает её. Артефакты пока остаются отдельной системой.


## Серверное лечение

- `POST /api/player/heal` принимает только известные лечебные предметы и проверяет их наличие в облачном инвентаре.
- Сервер рассчитывает восстановление с учётом класса медика, нанятого медика, его ранга и сюжетного выбора «Триаж».
- Сервер применяет шанс сохранения аптечки по выбору «Полевые наборы», обновляет прогресс медика и журнал.
- Telegram-клиент не рассчитывает здоровье и расход предметов самостоятельно: после команды применяет только возвращённый серверный snapshot.
- Локальная механика лечения доступна только в тестовом harness; production использует серверную команду.


## Модернизация убежища через сервер

- `POST /api/player/shelter/upgrade` принимает только четыре известные постройки: Медблок, Генераторная, Радиорубка и Мастерская.
- Стоимость каждого уровня задана на сервере; клиент передаёт только ID объекта и ожидаемую cloud revision.
- Worker проверяет текущий уровень, максимальный уровень, кредиты и каждый ресурс, затем атомарно списывает стоимость и сохраняет новый snapshot.
- Улучшение Медблока повышает максимальное здоровье и восстанавливает 12 HP, как и прежняя игровая механика.
- Telegram UI применяет только серверный snapshot. Локальный режим вне Telegram доступен только в тестовом harness.


## Крафт и торговец через сервер

- `POST /api/player/craft` принимает ID чертежа; Worker использует собственный allowlist рецептов и списывает только серверную стоимость.
- Чертежи сплава и микросхемы проверяют найм инженера и его серверный ранг.
- `POST /api/player/shop/buy` повторяет детерминированную почасовую ротацию ассортимента, серверные цены и лимит двух покупок каждого товара за час.
- `POST /api/player/shop/sell` продаёт только ресурсы из allowlist по серверной цене и только при наличии предмета.
- Все операции проверяют cloud revision, обновляют snapshot и увеличивают revision. Telegram UI применяет ответ сервера; локальные сохранения в production не используются.


## Подключение серверного PvE-боя без импорта локальных сохранений

- Telegram-клиент получает только серверный персонаж через /api/player/me. Старые localStorage-сохранения не читаются и не отправляются в API.
- После применения облачного snapshot клиент фиксирует профильную контрольную сумму. Серверный бой запускается только пока профиль совпадает с последним облачным состоянием.
- Начало экспедиции, ход и отступление используют /api/expeditions/start, /api/expeditions/action и /api/expeditions/abandon. Урон, здоровье противника и награды рассчитывает Worker.
- После каждого серверного хода клиент заново получает облачный snapshot и отображает его. Повторная локальная атака при сетевой ошибке запрещена.
- Активная серверная экспедиция восстанавливается из D1 после перезагрузки. Сюжетные боссы, награды и активные способности артефактов обрабатываются сервером. PvP-дуэли реализованы в `feature/pvp-duel-lobby`, но не объединены с `main` и не развёрнуты.


## Серверные небоевые события экспедиций

- Миграция `0005_expedition_event_state.sql` добавляет `event_json` к активной экспедиции; старые записи сохраняются.
- Worker выбирает событие, редкость, текст и допустимые варианты из серверного каталога четырёх районов. Клиент получает готовое событие, но не может подменить его описание, редкость или набор решений.
- `POST /api/expeditions/event/resolve` принимает только `runId`, `actionId`, `expectedSeq`, `expectedRevision` и `choiceId`. Награды, урон, гарантированная добыча, дополнительный ресурс и экипировка рассчитываются Worker.
- Облачный snapshot и завершение экспедиции записываются одной D1 batch-операцией с проверкой последовательности и revision. Повторный `actionId` возвращает сохранённый результат без повторной награды.
- Событие восстанавливается после перезагрузки Mini App. Telegram-клиент не вызывает локальный `resolveEvent` и не переключается на локальную награду при ошибке сети.
- Перенесены базовые бонусы редкости, артефактных пассивных эффектов, талантов, построек убежища, персонала, классов, случайной добычи и экипировки. Сюжетные улики, выборы кампании, четыре сюжетных босса, их фазы, награды и уникальные артефакты обрабатываются сервером.


## Серверное управление сюжетной кампанией

- `POST /api/story/action` обслуживает начало главы и выбор финального решения главы.
- Worker сверяет номер главы и этап с облачным snapshot, проверяет choice ID по серверному каталогу четырёх глав и сам записывает последствия в story state.
- Клиент Telegram передаёт только тип действия, идентификатор выбора и текущую revision. Название решения, переход к следующей главе и завершение кампании определяет сервер.
- Обновление snapshot выполняется с optimistic revision check; при конфликте клиент не применяет локальный выбор и просит повторить после синхронизации.
- Production-режим не допускает офлайн-игру. Тестовый harness может запускать локальные сценарии без сохранения реального прогресса.
- Активные способности артефактов и дополнительные механики мировых боссов остаются следующими этапами.


### Story bosses (server-authoritative)
- The four campaign guardians are selected only by the server when the matching chapter is at step 3 and its final mission is started; client-supplied boss flags or rewards are ignored.
- Boss HP/attack scaling, phase thresholds (65% and 30%), phase skills, status resistances, and rewards are calculated in the Worker.
- Victory awards the chapter's region-specific artifact with the existing rarity odds and passive values, XP/credits, regeneration, boss counter, run counter, and story clue/progression in the same cloud-save revision.
- Boss encounters are persisted in the existing expedition encounter/combat JSON and recover after Mini App reload.

### Server-authoritative artifact abilities
- Rare, epic and legendary active artifact abilities are resolved by the Worker; the client cannot supply artifact tier, damage, healing or shield state.
- The server verifies that an eligible artifact is owned and equipped, charges 3 energy, and applies the existing Impulse Strike (230%), Phase Shield (one fully absorbed attack including status effects), or Singularity Rift (290% damage and up to 17% max-health restoration).
- Artifact effects are persisted in the active expedition combat JSON and participate in the same phase, victory, reward, revision and replay-protection pipeline as ordinary actions.

### Server-authoritative Survivor objectives
- The existing 100-step Survivor objectives remain sequential and preserve the original group thresholds, baseline rules, reward formulas, milestone skill points, and 100th-goal bonus.
- The Worker derives progress from the cloud snapshot (runs, bosses, level, inventory, artifacts, owned/equipped gear, campaign steps and spent skill levels); clients submit only the next task ID and expected revision.
- Claiming a goal updates credits, XP, skill points, claimed IDs, the next goal baseline and the activity log in one optimistic D1 save update. Forged rewards and out-of-order claims are rejected.
- Existing cloud saves receive a one-time server-authored baseline for their current unclaimed goal; the starter character begins with the first baseline at zero.

### Cloud-owned artifacts and shelter personnel
- Artifact equip/unequip verifies ownership and updates equipped bonuses and health caps through a revision-checked server action.
- Hiring each shelter specialist uses a server allowlist and fixed resource costs; the client cannot set prices or grant staff.
- Personal staff stories validate hired status, rank gates, stage order and the final choice on the server. The existing permanent choice bonuses are consumed by server combat, healing and event calculations.
- The six paired staff incidents validate both participants, resolve once, and grant only the catalogued resource/credit reward.
- Existing server progression for staff ranks remains tied to completed expedition events and server healing actions.

### Persistent shared world and regional events
- D1 migration `0006_shared_world_state.sql` creates shared regional state and a contribution history.
- Four regions persist stability, threat and salvage pressure for all players. Each region receives a server-selected six-hour global event cycle.
- Global threat and the active regional event affect encounter probability; event and salvage pressure modifiers affect expedition-event rewards.
- Successful event choices contribute to the shared region: careful actions improve stability and reduce threat/resource pressure; risky scavenging increases threat and pressure.
- Contributions, the player's reward/save and expedition completion are committed in one D1 batch. The Telegram map displays the shared regional state and current global events.

## Публичные профили и список союзников

- При первой авторизации игрок получает случайный 12-символьный публичный код; Telegram ID не используется как идентификатор для обмена контактами.
- GET /api/social/overview возвращает собственный код, список принятых союзников и входящие/исходящие запросы. Публичная карточка показывает только имя, уровень, класс и число побеждённых боссов.
- POST /api/social/friends/request принимает только публичный код, проверяет существование игрока, запрещает запрос самому себе и ограничивает число исходящих незавершённых запросов.
- Встречные запросы автоматически превращаются в принятую связь; входящие запросы можно принять или отклонить через /api/social/friends/respond.
- Связи хранятся в D1 с канонической парой ID, внешними ключами и уникальным ограничением. Клиент не может назначить себе союзника или подделать профиль.
- Telegram UI показывает личный код, контакты и запросы; отряды и совместные вылазки реализованы через D1. Постоянный чат отряда и realtime-доставка через Durable Objects добавлены миграциями 0015–0016; сообщения доступны только текущим участникам отряда.


## Отряды и приглашения

- Миграция `0009_squads.sql` добавляет постоянные отряды до четырёх игроков, членство и приглашения.
- `GET /api/social/squad` возвращает текущий отряд, его публичный состав и входящие приглашения.
- `POST /api/social/squad/create` создаёт отряд; имя ограничено 3–32 символами, игрок может состоять только в одном отряде.
- `POST /api/social/squad/invite` доступен лидеру и принимает публичный код уже принятого союзника. Незнакомых игроков пригласить нельзя.
- `POST /api/social/squad/respond` принимает или отклоняет приглашение. Вступление повторно проверяет лимит в четыре места и уникальное членство на стороне D1.
- `POST /api/social/squad/leave` позволяет участнику покинуть отряд; выход лидера расформировывает отряд и удаляет приглашения.
- Публичные карточки отряда не раскрывают Telegram ID. Совместные экспедиции и передача лидерства описаны в следующих разделах; постоянный чат отряда реализован отдельным realtime-каналом.


### Shared player market
- D1 migration `0008_player_market.sql` creates escrowed player listings and idempotent trade records.
- The Worker allowlists tradable inventory resources and equipment, limits each seller to ten active listings, and validates quantity and unit price.
- Creating a listing removes the offered items from the seller's inventory into market escrow. Cancelling returns only the unsold remainder.
- Buying transfers items to the buyer, credits to the seller, and updates both player snapshots plus the listing in one guarded D1 batch. A unique action ID and stored result prevent duplicate purchases.
- The Telegram trading terminal exposes listing, buying and cancellation controls; seller Telegram IDs are never exposed in public listings.


## Совместные вылазки отряда
- Миграция `0010_squad_expeditions.sql` добавляет постоянные боевые операции отряда, персональное боевое состояние каждого участника и журнал idempotency-ключей.
- Лидер запускает боевую вылазку в одном из четырёх районов. Все участники текущего состава автоматически включаются в операцию.
- Запуск блокируется, если у кого-либо из участников активна одиночная экспедиция или здоровье равно нулю.
- У каждого участника собственная энергия, защита, эффекты и здоровье; состояние противника и последовательность действий общие.
- Ходы принимаются сервером с проверкой глобальной последовательности, ревизий всех сохранений и уникального action ID.
- После победы опыт и кредиты делятся между всеми участниками; найденный предмет получает участник, нанёсший завершающий удар.
- Совместная операция хранится в D1 и на текущем этапе обновляется запросами клиента; полноценный push/realtime-канал и автоматическая синхронизация всех участников ещё предстоят.
- Социальная панель использует адаптивную синхронизацию: при открытом профиле и активной дуэли/вылазке обновление идёт примерно раз в 10 секунд, без активных операций — раз в 30 секунд; при скрытой вкладке запросы не выполняются. Это polling, а не push, и не заменяет Durable Objects.


### Маршрут совместной вылазки
- Миграция `0011_squad_expedition_stages.sql` добавляет тип этапа и состояние общего события.
- Совместная операция проходит до восьми этапов: бой или событие, затем подтверждение лидера для перехода к следующему участку.
- События используют существующий серверный каталог районов и проверенный resolver; выбор одного участника влияет на общий мир.
- Опыт и кредиты за события делятся между всеми участниками, а расходники, урон, персональные сюжетные отметки и находки применяются к действовавшему оперативнику.
- Завершение последнего этапа закрывает операцию; поражение всего состава завершает её как неудачную.
- Одиночная экспедиция блокируется, пока персонаж участвует в активной операции отряда.

## PvP duel challenge lobby (foundation)
- D1 migration `0012_pvp_duels.sql` stores friend-to-friend duel invitations and their lifecycle without changing existing character saves.
- `GET /api/pvp` lists the authenticated player's pending and active duels using public profile identifiers only.
- `POST /api/pvp/challenge` accepts a friend's public ID and one of the four known regions; self-challenges, non-friends, defeated characters, active expeditions, and players already engaged in a duel are rejected.
- `POST /api/pvp/respond` lets only the invited player accept or decline. Invitations expire after ten minutes. Acceptance rechecks both server-owned character snapshots, health, and activity locks before creating the initial server-side combat state.
- `POST /api/pvp/cancel` lets only the challenger cancel a pending invitation.
- This section records the initial invitation foundation; turn resolution, rating and the Arena controls are described in the following PvP sections.

## PvP duel turns (server-authoritative foundation)
- Migration `0012_pvp_duels.sql` stores friend-only invitations and duel state; `0013_pvp_duel_actions.sql` stores idempotent action results with unique action IDs and duel sequence numbers.
- `GET /api/pvp/duel?duelId=...` returns only the authenticated participant's duel state and a privacy-filtered view of both combatants.
- `POST /api/pvp/action` accepts only `attack`, `heavy`, and `defend`; the Worker verifies participant, active status, turn ownership, energy, action sequence, and idempotency before resolving damage and guard effects.
- Each successful turn advances the shared sequence and passes the turn to the opponent. The final action writes both remaining health values to cloud snapshots and completes the duel in one D1 batch guarded by save revisions.
- Completed PvP duels award server-calculated Elo rating (K=32), with a 1000-point starting rating, wins/losses/played counters, and a floor of zero. A unique `pvp_duel_results.duel_id` prevents a second result for the same duel; the result, both rating updates, final save health, duel completion, and action receipt are committed in the same D1 batch.
- `GET /api/pvp/leaderboard?limit=10` returns up to 50 public entries plus the authenticated player’s own rating/rank. It exposes public ID, display name and PvP statistics only; Telegram IDs are never returned. The Arena panel displays the top ten and the current player’s record.
- A completed duel against the same opponent is rated at most once in a rolling 24-hour window. Repeat duels remain playable and count toward W/L/played statistics, but award zero rating; `rating_applied` records this explicitly.
- `GET /api/pvp/history?limit=20` returns the authenticated player’s latest 50 duel results with opponent display name, district, outcome, and rating change. Telegram IDs and private combat state are not exposed.
- PvP-дуэли, Elo-рейтинг, история, антифарм и рейтинг-aware очередь подбора реализованы в feature-ветке. Дополнительные XP/валютные награды, лечение и отступление в PvP ещё не реализованы. Realtime push отрядного чата реализован отдельно; обновление статуса дуэлей пока использует polling.
- Run the focused unit suite with `npm run test:pvp`; the complete server suite includes `npm run test:online` and `npm run test:combat`.



## Persistent squad chat

Squad chat history is stored in D1 (squad_chat_messages) and is available through the authenticated /api/social/squad/chat endpoints. Message writes use an idempotency key, enforce membership and per-player rate limits, and broadcast only after persistence. Realtime delivery uses a squad-scoped SquadRoom Durable Object; clients obtain a short-lived, single-use ticket from /api/social/squad/chat/ticket before opening the WebSocket. The room revalidates membership on connection and before each broadcast. D1 schema additions are migrations 0015_squad_chat.sql and 0016_squad_chat_tickets.sql; the Durable Object class is introduced with Wrangler migration tag v1.


## Rating-aware PvP matchmaking

The `/api/pvp/queue` endpoints maintain a short-lived D1 queue using the existing pvp_duels model. Match candidates are selected within a rating window that widens with wait time. A successful match creates a normal pending duel challenge, so both players use the existing accept/decline flow and the existing server-authoritative duel engine. Queue entries expire automatically and can be cancelled by their owner. The queue schema is migration 0017_pvp_duel_queue.sql; it does not introduce a second PvP match or rating system.


## PvP engagement locks and stale invitation expiry

- D1 migration `0018_pvp_duel_player_locks.sql` creates one unique engagement lock per player and backfills locks for existing pending/active duels without deleting duel or save rows.
- Database triggers reserve both participants when a pending/active duel is inserted, reject a second concurrent duel even when requests race, and release both locks when a duel becomes terminal. The Worker maps lock conflicts to a retry/409 response rather than an internal error.
- Queue join, manual challenge creation, and the player's PvP overview lazily expire pending invitations older than ten minutes. Expiry releases locks through the same database trigger.
- Squad membership is frozen while a shared expedition is active: invitation acceptance, member departure, and leader disband operations use D1 predicates that reject roster changes during the run. Expedition creation also verifies that the squad roster count still matches the validated roster, preventing concurrent join/leave operations from producing a mismatched participant list.
- D1 migration `0019_player_activity_locks.sql` adds a unique per-player activity lock shared by solo and squad expeditions. Database triggers reserve every participant on run creation, reject a solo/squad overlap even if both requests race, backfill existing active runs without rewriting them, and release reservations on terminal status or deletion.
- The same migration also cross-checks `pvp_duel_player_locks`: an active/pending duel blocks solo and squad expedition starts, while an expedition lock blocks new PvP challenges and prevents a pending legacy duel from becoming active. This closes the race between matchmaking/challenges and expedition entry.
