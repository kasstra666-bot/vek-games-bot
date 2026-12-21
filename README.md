# VEK GAMES BOT

Стартовый Telegram-бот на Python для запуска через Termux на Android.

## Безопасность токена
- Токен, ранее опубликованный в переписке, необходимо отозвать через @BotFather командой /revoke.
- Новый токен хранится только в локальном файле .env.
- Не добавляй .env в GitHub и не отправляй токен в чат.

## Установка на Android (Termux)

В Termux:

```bash
pkg update && pkg upgrade -y
pkg install git python -y
git clone https://github.com/kasstra666-bot/vek-games-bot.git
cd vek-games-bot
pip install -r requirements.txt
cp .env.example .env
nano .env
```

В файле .env впиши новый токен после BOT_TOKEN=. Сохрани: Ctrl+O, Enter, Ctrl+X.

Запуск:

```bash
python bot.py
```

Открой бота в Telegram и отправь /start.

## Команды
- /start — приветствие и меню.
- /games — снова показать меню.

## Сейчас реализовано
- Inline-меню VEK GAMES.
- Разделы «Приключения», «Инвентарь», «Магазин», «Персонаж», «Антиспам».
- Создание профиля и сохранение имени, уровня, опыта и кредитов в SQLite.

Игровые механики NEON DISTRICT, предметы, покупки, бои и антиспам-модерация пока являются заготовками и будут добавляться следующими обновлениями.

## Важно
На Android бот работает, пока Termux не остановлен системой. Для работы 24/7 позже потребуется VPS или другой постоянно работающий хостинг.
