<h1 align="center">
  <img src="https://raw.githubusercontent.com/Dushnyj/UTXEngine/main/web/logo.svg" width="64" height="64" alt=""><br>
  UTX Engine
</h1>

<p align="center">
  <strong>Редактор текстур Lineage II для Scryde High Five</strong><br>
  Просмотр пакетов UTX, работа со слоями и сборка собственных пакетов из PNG.
</p>

<p align="center">
  <a href="https://dushnyj.github.io/UTXEngine/"><strong>Открыть UTX Engine →</strong></a>
  &nbsp;·&nbsp; <a href="https://github.com/Dushnyj/UTXEngine/blob/main/docs/editor.md">Руководство</a>
  &nbsp;·&nbsp; <a href="docs/sdk.md">SDK</a>
  &nbsp;·&nbsp; <a href="https://github.com/Dushnyj/UTXEngine/issues">Сообщить об ошибке</a>
</p>

![Поиск по Icon.utx: группы, сетка иконок и выбранная текстура с каналами и уровнями MIP](https://raw.githubusercontent.com/Dushnyj/UTXEngine/main/docs/editor.png)

## Изменить иконку в готовом пакете

1. Перетащите `Icon.utx` в [редактор](https://dushnyj.github.io/UTXEngine/). Запрос `skill* size:32x32` оставит в сетке иконки умений размером 32 × 32.
2. Выберите текстуру и нажмите <kbd>E</kbd>. Добавьте рамку или текст. Переключитесь на **В UTX**, чтобы увидеть результат после кодирования.
3. Нажмите **Применить**. В обозревателе выберите **Сохранить UTX**, проверьте список правок и скачайте копию пакета.

**В UTX попадает готовое изображение.** Чтобы позже вернуться к слоям, сохраните шаблон отдельно. В редакторе слоёв <kbd>Ctrl</kbd> + <kbd>S</kbd> сохраняет шаблон, а в обозревателе открывает список изменений пакета.

## Создать UTX из PNG

Файлы игры для этого не нужны. Нажмите **Создать UTX**, задайте имя пакета и выберите **Добавить PNG**. Проверьте пути текстур, например `Skills.Buffs.Haste`, и нажмите **Скачать UTX**.

Собственный пакет можно [пересобрать](https://github.com/Dushnyj/UTXEngine/blob/main/docs/editor.md#создание-самостоятельного-utx), добавив или удалив текстуры. В существующих игровых пакетах редактор заменяет изображения без перестройки таблиц объектов. Переименование текстуры не обновляет ссылки на неё в других файлах.

## Возможности редактора

| Задача | Инструменты |
| --- | --- |
| [Найти текстуру](https://github.com/Dushnyj/UTXEngine/blob/main/docs/editor.md#обозреватель) | Поиск по пакетам, группам, размеру и формату. Просмотр каналов и уровней детализации (MIP) |
| [Оформить серию иконок](https://github.com/Dushnyj/UTXEngine/blob/main/docs/editor.md#графический-редактор-и-шаблоны) | Слои, кисть, маски, текст и общий шаблон для выделенных текстур |
| [Обработать изображения в другом редакторе](https://github.com/Dushnyj/UTXEngine/blob/main/docs/editor.md#экспорт-и-обратная-замена) | Экспорт PNG или ZIP и обратная замена с проверкой путей и конфликтов |
| [Проверить совместимость](https://github.com/Dushnyj/UTXEngine/blob/main/docs/editor.md#совместимость) | DXT1, DXT3, DXT5, RGBA8, P8 и G16. Возможность записи зависит от структуры пакета |

Файлы обрабатываются в браузере. Редактор создаёт копии и не меняет открытые оригиналы. Если на одну текстуру ссылаются несколько умений, замена будет видна у всех. Для отдельных умений и уровней используйте [Pro at Home](https://github.com/Dushnyj/ProAtHome).

## UTX Engine SDK

- `utx-engine` — открыть пакет, получить текстуры и прочитать пиксели.
- `utx-engine/sdk` — описать правки, проверить предпросмотр и собрать результат.
- `utx-engine/native` — работать с уже известной разметкой текстур.

SDK принимает байты и не записывает файлы самостоятельно. Веб-редактор и React для него не нужны.

[Первый пример](docs/sdk.md#первый-запуск) · [Установка и обновление](https://github.com/Dushnyj/UTXEngine/blob/main/docs/releases.md) · [Релизы на GitHub](https://github.com/Dushnyj/UTXEngine/releases) · [История изменений](CHANGELOG.md)

## Локальный запуск

Для сборки нужны **Node.js 24+** и **npm**. Копия клиента не требуется.

```sh
git clone https://github.com/Dushnyj/UTXEngine.git
cd UTXEngine
npm ci
npm run build:web
```

Откройте **`site/index.html`** в Chrome или Edge. Это автономный файл, запускать сервер не нужно.

<details>
<summary><strong>Разработка и проверка сборки</strong></summary>

| Команда | Результат |
| --- | --- |
| `npm run check` | Проверка типов, модульные тесты, сборка библиотеки и редактора |
| `npm run test:web` | Браузерные сценарии на собранном сайте |
| `npm run test:sdk` | Установка архива SDK, проверка типов и запуск примеров в Node.js и Chrome |
| `npm run pack:sdk` | Архив SDK в `exports/` |

Для `test:web` и `test:sdk` нужен Google Chrome. Тестовые пакеты создаются без файлов клиента.

[Сборки и проверки в GitHub Actions](https://github.com/Dushnyj/UTXEngine/actions/workflows/check.yml)

</details>

---

**Другие инструменты** · [DATelier](https://github.com/Dushnyj/DATelier) для таблиц DAT · [Pro at Home](https://github.com/Dushnyj/ProAtHome) для настройки интерфейса игры
