import logging
import os
import sqlite3
from pathlib import Path

from dotenv import load_dotenv
from telegram import InlineKeyboardButton, InlineKeyboardMarkup, Update
from telegram.ext import Application, CallbackQueryHandler, CommandHandler, ContextTypes

BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env")
TOKEN = os.getenv("BOT_TOKEN")
DB_PATH = BASE_DIR / "vek_games.sqlite3"

logging.basicConfig(
    format="%(asctime)s | %(levelname)s | %(name)s | %(message)s",
    level=logging.INFO,
)
log = logging.getLogger("vek-games")


def db():
    return sqlite3.connect(DB_PATH)


def init_db():
    with db() as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS players (
                user_id INTEGER PRIMARY KEY,
                username TEXT,
                display_name TEXT NOT NULL,
                credits INTEGER NOT NULL DEFAULT 100,
                level INTEGER NOT NULL DEFAULT 1,
                xp INTEGER NOT NULL DEFAULT 0
            )
        """)


def register_player(user):
    name = user.full_name or "Игрок"
    with db() as conn:
        conn.execute("""
            INSERT INTO players (user_id, username, display_name)
            VALUES (?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET
                username = excluded.username,
                display_name = excluded.display_name
        """, (user.id, user.username, name))
        row = conn.execute(
            "SELECT display_name, credits, level, xp FROM players WHERE user_id = ?",
            (user.id,),
        ).fetchone()
    return row


def main_keyboard():
    return InlineKeyboardMarkup([
        [InlineKeyboardButton("⚔️ Приключения", callback_data="adventures"),
         InlineKeyboardButton("🎒 Инвентарь", callback_data="inventory")],
        [InlineKeyboardButton("🛒 Магазин", callback_data="shop"),
         InlineKeyboardButton("🧑‍🚀 Персонаж", callback_data="profile")],
        [InlineKeyboardButton("🛡️ Антиспам", callback_data="antispam")],
    ])


def back_keyboard():
    return InlineKeyboardMarkup([[InlineKeyboardButton("⬅️ Главное меню", callback_data="home")]])


async def start(update: Update, context: ContextTypes.DEFAULT_TYPE):
    register_player(update.effective_user)
    await update.effective_message.reply_text(
        "🎮 VEK GAMES\n\nДобро пожаловать в игровую вселенную!\nВыбирай раздел:",
        reply_markup=main_keyboard(),
    )


async def games(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await update.effective_message.reply_text("🎮 Выбери раздел:", reply_markup=main_keyboard())


async def menu_callback(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    await query.answer()
    key = query.data

    if key == "home":
        await query.edit_message_text(
            "🎮 VEK GAMES\n\nВыбирай раздел:",
            reply_markup=main_keyboard(),
        )
        return

    if key == "profile":
        name, credits, level, xp = register_player(query.from_user)
        text = (
            "🧑‍🚀 ПЕРСОНАЖ\n\n"
            f"Имя: {name}\nУровень: {level}\nОпыт: {xp} XP\nКредиты: {credits} 🪙"
        )
    elif key == "inventory":
        text = "🎒 ИНВЕНТАРЬ\n\nПока пусто. В следующем обновлении добавим предметы и экипировку."
    elif key == "shop":
        text = "🛒 МАГАЗИН\n\nМагазин готовится к открытию. Скоро появятся товары и покупки за кредиты."
    elif key == "adventures":
        text = (
            "⚔️ ПРИКЛЮЧЕНИЯ\n\n"
            "NEON DISTRICT: Последний сигнал\n"
            "Игровая зона готовится. Следующим этапом добавим районы, бои и награды."
        )
    elif key == "antispam":
        text = "🛡️ АНТИСПАМ\n\nРаздел-заготовка. Настройки защиты и модерации добавим отдельно."
    else:
        text = "Раздел пока не найден."

    await query.edit_message_text(text, reply_markup=back_keyboard())


def main():
    if not TOKEN:
        raise RuntimeError(
            "Не найден BOT_TOKEN. Создай файл .env на основе .env.example "
            "и добавь туда новый токен от BotFather."
        )
    init_db()
    app = Application.builder().token(TOKEN).build()
    app.add_handler(CommandHandler("start", start))
    app.add_handler(CommandHandler("games", games))
    app.add_handler(CallbackQueryHandler(menu_callback))
    log.info("VEK GAMES запущен. Нажми Ctrl+C для остановки.")
    app.run_polling()


if __name__ == "__main__":
    main()
