<p align="center">
  <img src="web/logo.svg" width="68" height="68" alt="Логотип UTX Engine">
</p>

<h1 align="center">UTX Engine</h1>

<p align="center">
  <strong>Браузерный редактор текстур Lineage II и библиотека TypeScript</strong><br>
  6 форматов текстур · Слои и шаблоны · Пакетный экспорт
</p>

<p align="center">
  <a href="https://dushnyj.github.io/UTXEngine/"><strong>Открыть редактор ↗</strong></a>
  · <a href="docs/editor.md">Руководство</a>
  · <a href="docs/sdk.md">SDK</a>
  · <a href="docs/releases.md">Установка</a>
  · <a href="https://github.com/Dushnyj/UTXEngine/releases">Релизы</a>
</p>

![UTX Engine: поиск текстур и просмотр выбранного уровня](docs/editor.png)

Откройте папку, найдите текстуру по имени или размеру, измените её и скачайте
новый пакет. **Файлы обрабатываются в браузере. Оригиналы на диске не меняются.**

## Начать работу

1. Откройте [UTX Engine](https://dushnyj.github.io/UTXEngine/) в Chrome или Edge.
2. Перетащите UTX в окно. Для поиска иконок попробуйте `skill* size:32x32`.
3. Выберите текстуру и нажмите `E`. Измените изображение, примените правки и
   нажмите `Ctrl+S`, чтобы проверить список изменений и сохранить копию.

Нет исходного пакета? Нажмите **Создать UTX**, добавьте PNG и укажите путь
внутри пакета, например `Skills.Buffs.Haste`. Файлы игры в приложение не входят.

## Возможности

| Задача | Как это работает |
| --- | --- |
| [Просмотр](docs/editor.md#обозреватель) | Каталог пакетов и групп, фильтры, каналы, уровни MIP, сравнение текстур |
| [Редактирование](docs/editor.md#графический-редактор-и-шаблоны) | Слои, маски, кисть, текст, атласы, шаблоны для целой выборки |
| [Экспорт и замена](docs/editor.md#экспорт-и-обратная-замена) | PNG и ZIP, сопоставление по пути, проверка конфликтов и повторное открытие результата |
| [Создание](docs/editor.md#создание-самостоятельного-utx) | Сборка из PNG, вложенные группы, пересборка собственных пакетов |
| [Совместимость](docs/editor.md#совместимость) | DXT1, DXT3, DXT5, RGBA8, P8, G16. Проверка структуры, а не только расширения файла |

В существующих игровых пакетах редактор меняет данные текстур, не перестраивая
таблицы объектов. Добавлять и удалять объекты можно в пакетах, созданных самим
UTX Engine. [Что проверено на образцах Scryde](docs/scryde-validation.md).

## SDK

Установите [версионный архив SDK](https://github.com/Dushnyj/UTXEngine/releases) напрямую через npm:

```sh
npm install --save-exact https://github.com/Dushnyj/UTXEngine/releases/download/sdk-v1.2.0/utx-engine-1.2.0.tgz
```

Для транзакций используйте `utx-engine/sdk`, для работы с готовой разметкой — `utx-engine/native`.
Импорты из внутренних каталогов сборки не нужны.

Ядро не зависит от React и не открывает файлы по пути. Приложение передаёт
имя пакета и байты, а само решает, куда записать результат. Например, чтобы
прочитать первую текстуру в Node.js:

```js
import { readFile } from 'node:fs'
import { openUtx } from 'utx-engine'

const pack = openUtx('Icon.utx', await readFile('Icon.utx'))
const first = pack.textures[0]
if (first) {
  const { rgba } = pack.pixels(first.path)
  console.log(first.path, first.width, first.height, rgba.length)
}
```

[Установка из GitHub Releases](docs/releases.md) · [Примеры и API](docs/sdk.md) · [История изменений](CHANGELOG.md)

Для пакетной сборки используйте `utx-engine/sdk`. Низкоуровневые операции с
блоками DXT и уровнями MIP доступны через `utx-engine/native`. Импортировать
внутренние файлы из `dist/` не нужно.

## Локальная сборка

Нужны Node.js 24+ и npm. Игровые файлы для сборки и основных тестов не требуются.

```sh
npm ci
npm run check
```

Откройте **`site/index.html`** без сервера. Это автономный файл со встроенными
шрифтами, обработчиками и стилями. Для сборки только сайта используйте
`npm run build:web`, для получения локального архива SDK — `npm run pack:sdk`.

[Сценарии тестирования](docs/editor.md#разработка-и-тесты) · [Правила выпуска SDK](docs/releases.md)

## Связанные проекты

- [DATelier](https://github.com/Dushnyj/DATelier) — редактор таблиц DAT и SDK для работы с записями клиента.
- [ProAtHome](https://github.com/Dushnyj/ProAtHome) — наборы модификаций интерфейса на базе обоих SDK.
