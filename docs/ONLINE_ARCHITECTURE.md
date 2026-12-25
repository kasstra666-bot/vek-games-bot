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
4. Durable Objects — комнаты районов, кооперативные экспедиции, чат и синхронизация (позднее).
5. GitHub Actions — проверки Worker и браузерной совместимости.

## Реализовано
- HMAC-проверка Telegram.WebApp.initData и срока auth_date.
- Аккаунты по Telegram ID и bearer-сессии; в D1 хранится только SHA-256 токена.
- Первый авторизованный запрос `/api/player/me` создаёт серверный стартовый snapshot через `INSERT OR IGNORE`.
- Начальные характеристики, ресурсы и предметы определяются Worker; клиентский snapshot не принимается.
- `/api/player/me` возвращает облачный snapshot и revision.
- Маршруты `/api/player/migrate` и `/api/player/import-local` удалены. Старый `vek-demo-save` не импортируется.
- Клиентская кнопка импорта и логика чтения/отправки legacy-сохранения удалены.
- D1-схема предусматривает общие события, гильдии и рынок; эти функции пока не активированы.

## Граница безопасности
Текущий игровой UI пока не синхронизирован полностью с облачным snapshot. Большинство боёв, наград, крафта, магазина, инвентаря и прогрессии всё ещё рассчитываются в браузере. Поэтому этот этап — чистый серверный старт персонажа, а не завершённый online-only релиз. PvP, торговля и рейтинги остаются выключенными.

Следующие серверные команды: экипировка, крафт, покупки, задания, восстановление состояния UI и полная интеграция боевого цикла. Прокачка навыков и выбор класса имеют серверные endpoints, ожидающие подключения клиента. Сервер сам рассчитывает RNG, урон, стоимость, награды и лимиты; клиент передаёт только намерение.

## Сохранения
- Старый ключ `vek-demo-save` не является источником серверного прогресса и не импортируется.
- Новые персонажи создаются только на стороне Worker; повторный запрос не сбрасывает существующее облачное сохранение.
- `schemaVersion 1` хранит серверный snapshot в D1.
- После Telegram-авторизации игровой UI заменяет локальные данные серверным snapshot; legacy `vek-demo-save` не читается и локальные изменения не записываются в Telegram-сессии.
- Выбор класса и прокачка навыков в Telegram Mini App отправляются на сервер с текущей revision; локальные значения не используются как источник этих операций.
- Остальные игровые действия (экспедиции вне серверного боевого цикла, инвентарь, крафт, магазин, сюжетные и убежищные награды) ещё не переведены на сервер и не должны считаться защищёнными или постоянно синхронизированными.
- Добавлен серверный `POST /api/player/skills/upgrade`: сервер проверяет allowlist навыков, стоимость, prerequisites, лимит уровня 5 и ожидаемую revision; клиент не может прислать произвольные очки или уровень навыка.
- Кнопки дерева навыков подключены к endpoint в Telegram Mini App. Вне Telegram локальный режим остаётся только для разработки.
- Добавлен `POST /api/player/class/select`: сервер проверяет класс по allowlist, сохраняет выбор, соблюдает 24-часовой cooldown и сохраняет долю текущего здоровья при смене класса. В Telegram Mini App выбор класса подключён к этому endpoint.

## Развёртывание
1. Создать D1: `npx wrangler d1 create vek-games-online`.
2. Подставить `database_id` в `wrangler.toml`.
3. Выполнить миграции: `npx wrangler d1 migrations apply vek-games-online --remote`.
4. Добавить секрет: `npx wrangler secret put BOT_TOKEN`.
5. Указать origin Mini App в `ALLOWED_ORIGINS`.
6. Опубликовать API: `npx wrangler deploy`.
7. Задать `window.VEK_API_BASE` перед `online-client.js`, если API размещён не на том же origin. Bot token не публиковать в клиентском коде.

## Серверный боевой цикл
- `POST /api/expeditions/start` создаёт серверную экспедицию и выбирает encounter.
- `GET /api/expeditions/active` восстанавливает активную экспедицию.
- `POST /api/expeditions/action` принимает только идентификатор хода, ожидаемую последовательность и разрешённое действие.
- Сервер сохраняет состояние боя и выдаёт награды один раз; повторный `actionId` идемпотентен.
- Четыре сюжетных босса, серверные фазы, серверные награды с уникальными артефактами и продвижение сюжетной кампании рассчитываются Worker; браузерный E2E проверяет запуск и победу через облачный API. Активные способности артефактов остаются отдельным этапом.

## Этапы
A — аккаунты и чистый старт: Telegram auth, сессии, серверное создание стартового персонажа; перенос старых сохранений отключён.
B — облачный прогресс: единая загрузка/сохранение, атомарные команды и серверная проверка всех игровых операций.
C — постоянный мир: общие районные события и таймеры, репутация фракций, публичные контракты.
D — социальные системы: профили, друзья, отряды, гильдии, чат, совместные экспедиции и рейдовые боссы.
E — экономика и PvP: серверный рынок, безопасная передача предметов, дуэли и PvP-зоны.

## Текущие ограничения
Worker и D1 ещё не развёрнуты/не настроены: `wrangler.toml` содержит placeholder database_id. Этот этап не включает online-only блокировку и не завершает серверную синхронизацию игрового процесса.

## Чистый старт
- Старый локальный прогресс не переносится ни автоматически, ни по кнопке.
- Начальные параметры и ресурсы выдаёт Worker при первом запросе `/api/player/me`.
- Повторная регистрация не перезаписывает существующее облачное сохранение.
- Пока все игровые команды не перенесены на сервер, клиентский игровой цикл нельзя считать защищённым от подмены.

## Экипировка через сервер

- `POST /api/player/gear` выполняет экипировку и снятие предмета только при наличии предмета в серверном инвентаре.
- Сервер определяет допустимый слот по allowlist предметов, возвращает заменённое снаряжение в инвентарь и ограничивает здоровье новым максимумом.
- Telegram UI обновляет экипировку и инвентарь только из серверного snapshot; локальный fallback вне Telegram сохранён для разработки.
- Каждая операция проверяет числовую cloud revision и атомарно увеличивает её. Артефакты пока остаются отдельной системой.


## Серверное лечение

- `POST /api/player/heal` принимает только известные лечебные предметы и проверяет их наличие в облачном инвентаре.
- Сервер рассчитывает восстановление с учётом класса медика, нанятого медика, его ранга и сюжетного выбора «Триаж».
- Сервер применяет шанс сохранения аптечки по выбору «Полевые наборы», обновляет прогресс медика и журнал.
- Telegram-клиент не рассчитывает здоровье и расход предметов самостоятельно: после команды применяет только возвращённый серверный snapshot.
- Локальный режим разработки вне Telegram сохраняет прежнюю механику лечения.


## Модернизация убежища через сервер

- `POST /api/player/shelter/upgrade` принимает только четыре известные постройки: Медблок, Генераторная, Радиорубка и Мастерская.
- Стоимость каждого уровня задана на сервере; клиент передаёт только ID объекта и ожидаемую cloud revision.
- Worker проверяет текущий уровень, максимальный уровень, кредиты и каждый ресурс, затем атомарно списывает стоимость и сохраняет новый snapshot.
- Улучшение Медблока повышает максимальное здоровье и восстанавливает 12 HP, как и прежняя игровая механика.
- Telegram UI применяет только серверный snapshot. Локальный режим вне Telegram оставлен для разработки.


## Крафт и торговец через сервер

- `POST /api/player/craft` принимает ID чертежа; Worker использует собственный allowlist рецептов и списывает только серверную стоимость.
- Чертежи сплава и микросхемы проверяют найм инженера и его серверный ранг.
- `POST /api/player/shop/buy` повторяет детерминированную почасовую ротацию ассортимента, серверные цены и лимит двух покупок каждого товара за час.
- `POST /api/player/shop/sell` продаёт только ресурсы из allowlist по серверной цене и только при наличии предмета.
- Все операции проверяют cloud revision, обновляют snapshot и увеличивают revision. Telegram UI применяет только ответ сервера; локальный режим вне Telegram сохранён.


## Подключение серверного PvE-боя без импорта локальных сохранений

- Telegram-клиент получает только серверный персонаж через /api/player/me. Старые localStorage-сохранения не читаются и не отправляются в API.
- После применения облачного snapshot клиент фиксирует профильную контрольную сумму. Серверный бой запускается только пока профиль совпадает с последним облачным состоянием.
- Начало экспедиции, ход и отступление используют /api/expeditions/start, /api/expeditions/action и /api/expeditions/abandon. Урон, здоровье противника и награды рассчитывает Worker.
- После каждого серверного хода клиент заново получает облачный snapshot и отображает его. Повторная локальная атака при сетевой ошибке запрещена.
- Активная серверная экспедиция восстанавливается из D1 после перезагрузки. Сюжетные боссы и их награды обрабатываются сервером; активные способности артефактов остаются отдельным этапом; PvP выключен.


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
- Офлайн-режим сохраняет прежнее локальное поведение.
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
- Telegram UI показывает личный код, контакты и запросы в разделе профиля. Это асинхронный социальный слой; чат, отряды и realtime-синхронизация будут добавлены отдельно.


## Отряды и приглашения

- Миграция `0009_squads.sql` добавляет постоянные отряды до четырёх игроков, членство и приглашения.
- `GET /api/social/squad` возвращает текущий отряд, его публичный состав и входящие приглашения.
- `POST /api/social/squad/create` создаёт отряд; имя ограничено 3–32 символами, игрок может состоять только в одном отряде.
- `POST /api/social/squad/invite` доступен лидеру и принимает публичный код уже принятого союзника. Незнакомых игроков пригласить нельзя.
- `POST /api/social/squad/respond` принимает или отклоняет приглашение. Вступление повторно проверяет лимит в четыре места и уникальное членство на стороне D1.
- `POST /api/social/squad/leave` позволяет участнику покинуть отряд; выход лидера расформировывает отряд и удаляет приглашения.
- Публичные карточки отряда не раскрывают Telegram ID. Совместные экспедиции, передача лидерства и чат не включены в этот этап и появятся после серверной синхронизации группового боя.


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
- На первом этапе бой асинхронный: участники обновляют состояние операции вручную. Realtime-синхронизация и совместные события будут следующим этапом.


### Маршрут совместной вылазки
- Миграция `0011_squad_expedition_stages.sql` добавляет тип этапа и состояние общего события.
- Совместная операция проходит до восьми этапов: бой или событие, затем подтверждение лидера для перехода к следующему участку.
- События используют существующий серверный каталог районов и проверенный resolver; выбор одного участника влияет на общий мир.
- Опыт и кредиты за события делятся между всеми участниками, а расходники, урон, персональные сюжетные отметки и находки применяются к действовавшему оперативнику.
- Завершение последнего этапа закрывает операцию; поражение всего состава завершает её как неудачную.
- Одиночная экспедиция блокируется, пока персонаж участвует в активной операции отряда.


### Realtime-рация отряда (Durable Objects)
- D1 migration `0013_squad_chat_tickets.sql` добавляет короткоживущие одноразовые билеты WebSocket; в таблице хранится только SHA-256 билета.
- `POST /api/social/squad/chat/ticket` выдаёт билет только авторизованному участнику действующего отряда. Билет действует 30 секунд и погашается атомарным `DELETE ... RETURNING` при подключении.
- Worker проверяет Origin и членство до обращения к namespace Durable Objects. Клиент не получает прямого доступа к комнате и не может выбрать произвольный squad ID.
- `SquadRoom` — отдельный SQLite Durable Object на отряд. Он повторно проверяет членство при подключении и перед каждой рассылкой, а клиентские сообщения по WebSocket отклоняет: канал предназначен только для серверной доставки.
- D1 остаётся источником истины: сообщение сначала записывается существующим chat endpoint, затем Worker отправляет событие в DO. Повтор idempotency action ID не создаёт повторную рассылку.
- Telegram-клиент получает WebSocket через одноразовый билет. При потере соединения включается прежний polling каждые 8 секунд; история и отправка продолжают работать через существующие D1 endpoints.
- Для Wrangler добавлен binding `SQUAD_ROOMS` и additive SQLite Durable Object migration `v1`. Production D1 migration и Worker deployment остаются частью единого финального выпуска.

### Realtime-рация отряда (Durable Objects)
- D1 migration `0013_squad_chat_tickets.sql` добавляет короткоживущие одноразовые билеты WebSocket; в таблице хранится только SHA-256 билета.
- `POST /api/social/squad/chat/ticket` выдаёт билет только авторизованному участнику действующего отряда. Билет действует 30 секунд и погашается атомарным `DELETE ... RETURNING` при подключении.
- Worker проверяет Origin и членство до обращения к namespace Durable Objects. Клиент не получает прямого доступа к комнате и не может выбрать произвольный squad ID.
- `SquadRoom` — отдельный SQLite Durable Object на отряд. Он повторно проверяет членство при подключении и перед каждой рассылкой, а клиентские сообщения по WebSocket отклоняет: канал предназначен только для серверной доставки.
- D1 остаётся источником истины: сообщение сначала записывается существующим chat endpoint, затем Worker отправляет событие в DO. Повтор idempotency action ID не создаёт повторную рассылку.
- Telegram-клиент получает WebSocket через одноразовый билет. При потере соединения включается прежний polling каждые 8 секунд; история и отправка продолжают работать через существующие D1 endpoints.
- Для Wrangler добавлен binding `SQUAD_ROOMS` и additive SQLite Durable Object migration `v1`. Production D1 migration и Worker deployment остаются частью единого финального выпуска.

### Постоянная рация отряда
- D1 migration `0012_squad_chat.sql` хранит историю сообщений отряда с привязкой к составу и публичным именем отправителя.
- `GET /api/social/squad/chat` выдаёт последние 50 сообщений или новые сообщения после курсора; доступ проверяется по текущему членству.
- `POST /api/social/squad/chat` принимает только текст и idempotency action ID. Сервер ограничивает длину 500 символами, частоту отправки и объём сообщений за короткое окно.
- Повтор action ID не создаёт дубликат; конфликтующий повтор отклоняется. После выхода из отряда игрок теряет доступ к его истории.
- Telegram UI показывает рацию в панели отряда и синхронизирует новые сообщения коротким опросом. Это постоянный асинхронный канал; WebSocket/ Durable Objects остаются следующим этапом realtime-синхронизации.
