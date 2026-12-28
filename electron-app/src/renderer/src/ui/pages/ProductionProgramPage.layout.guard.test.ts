import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// Экран производственных программ после промта КАРМАНА #179: плашки по
// свежести правки, открытая программа — на весь экран, плашки при этом сжаты
// в вертикальные полоски с периодом.
//
// Сторож по тексту страницы — как и остальные сторожи этого экрана: проверять
// надо именно ПОРЯДОК и НАЛИЧИЕ (иначе правка тихо вернёт «плашки как приехали
// из реплики» или «программа снова занимает половину экрана»).
//
// Сами правила проверяются числами в `utils/productionProgramLayout.test.ts` —
// здесь проверяется, что страница берёт ИХ, а не пишет свои.

function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
}

const PAGE = src('./ProductionProgramPage.tsx');

describe('производственная программа — порядок плашек и раскладка (#179)', () => {
  it('карточки плоского списка — по свежести правки, а не «как приехали из реплики»', () => {
    expect(PAGE, 'плашки должны идти через правило свежести').toContain(
      'sortProductionProgramsByFreshness(allPrograms',
    );
    // Сырой список в разметку попадать не должен: это и есть «случайный порядок».
    expect(PAGE, 'на экран выводится несортированный список программ').not.toContain('allPrograms.map');
    expect(PAGE, 'плашки перечисляются отсортированным списком').toContain('programs.map');
  });

  it('рельс открытой программы — по календарю, от старших к более новым (04.12.2026)', () => {
    // Решение владельца 04.12.2026: «по календарному расположению, сверху вниз, от
    // старших к более новым». Правило живёт в макете, страница берёт его, а не
    // пишет своё.
    expect(PAGE, 'рельс должен идти через правило календарного порядка').toContain(
      'sortProductionProgramsByPeriod(programs)',
    );
    expect(PAGE, 'полоски рельса перечисляются в календарном порядке').toContain(
      'programsByCalendar.map',
    );
  });

  it('каталог по периодам — на экране (год → месяц → половина → цех → программа)', () => {
    expect(PAGE, 'на экране нет каталога программ по периодам').toContain('ProductionProgramNavigator');
    expect(PAGE, 'каталог рисуется узлами иерархии').toContain('hierarchy={hierarchy}');
    expect(PAGE, 'в каталоге есть переключатель на плоский список').toContain('data-pp-action="toggle-catalog"');
  });

  it('в каталоге программа создаётся из узла — с датами и цехом узла', () => {
    expect(PAGE, 'создание программы должно принимать предзаполнение из узла').toContain(
      'onCreateInPeriod={(args) => void createProgram(args)}',
    );
    expect(PAGE, 'создание из узла — с его датами').toContain('periodStart: periodStart.getTime(),');
    expect(PAGE, 'создание из узла — с его датами').toContain('periodEnd: periodEnd.getTime(),');
    expect(PAGE, 'создание из узла — с его цехом').toContain('shop: shopText,');
  });

  it('цех узла важнее «первого цеха справочника» (04.12.2026)', () => {
    // Справочник и имя цеха в программе могут отличаться пробелом («Цех № 1» и
    // «Цех №1») — это один и тот же цех. Но если цеха узла в справочнике нет
    // ВООБЩЕ, программа должна остаться с цехом УЗЛА: первый цех справочника —
    // это чужой цех, и оператор получил бы не то, куда провалился.
    expect(PAGE, 'имя цеха узла должно выигрывать у первого цеха справочника').toContain(
      "const shopText = chosen ? chosen.label : wantedShop || 'Цех № 1';",
    );
    expect(PAGE, 'для цеха из узла первый цех справочника не подставляется').toContain(
      'fromNode ? null : workshops[0]',
    );
  });

  it('график план/факт по половинам месяца — по кнопке в развёрнутом списке', () => {
    expect(PAGE, 'нет кнопки построения графика').toContain('data-pp-action="build-chart"');
    expect(PAGE, 'график не построен').toContain('ProductionProgramPlanFactChart');
    expect(PAGE, 'в развёрнутом списке нет таблицы по периодам').toContain('ProductionProgramPlanFactTable');
  });

  it('программа с несохранённой правкой берёт время с клиента', () => {
    // Серверное время программы до прихода зеркала старое — без клиентской
    // метки свежая правка осталась бы внизу списка.
    expect(PAGE, 'нужна клиентская метка правки').toContain('setLocalEdits(');
    expect(PAGE, 'метка ставится вместе с пометкой «не сохранена»').toContain('markUnsaved');
  });

  it('открытая программа занимает максимум экрана', () => {
    expect(PAGE, 'раскладку собирает правило, а не страница руками').toContain('productionProgramLayout(');
    expect(PAGE, 'ширины колонок берутся из раскладки').toContain(
      'gridTemplateColumns: `${layout.listColumn} ${layout.programColumn}`',
    );
    // Старая раскладка — программа на половине экрана.
    expect(PAGE, 'вернулась половинная раскладка экрана').not.toContain(
      "gridTemplateColumns: 'minmax(260px, 340px) minmax(0, 1fr)'",
    );
  });

  it('при открытой программе плашки сжаты в вертикальные полоски с периодом', () => {
    expect(PAGE, 'нет вертикальной надписи на полоске').toContain("writingMode: 'vertical-rl'");
    expect(PAGE, 'надпись полоски не содержит периода').toContain('productionProgramStripLabel(');
    expect(PAGE, 'полоска не помечена как полоска').toContain('data-pp-tile="strip"');
  });

  it('полоска плашки — по ширине своей надписи, а не во всю ширину рельса', () => {
    // Владелец 05.12.2026: подпись полоски вертикальная и занимает одну узкую
    // колонку, а полоска была во всю ширину рельса (88 px) ⇒ пустое место слева и
    // справа от текста. Полоска жмётся к надписи, рельс её центрирует.
    expect(PAGE, 'полоска не жмётся к своей надписи').toContain("width: 'fit-content'");
    expect(PAGE, 'полоска растянута на всю ширину рельса').not.toContain("width: '100%',\n          borderRadius: 8,");
    // Рельс центрирует полоски — иначе «по ширине текста» прижало бы их в угол.
    expect(PAGE, 'рельс не центрирует полоски').toContain("justifyItems: 'center'");
  });

  it('есть кнопка возврата к списку программ, и плашки при этом видны', () => {
    expect(PAGE, 'нет кнопки возврата к списку').toContain('data-pp-action="back-to-list"');
    expect(PAGE, 'возврат не говорит, куда возвращает').toContain('Вернуться к списку производственных программ');
    // Плашки остаются на экране: рельс рисуется всегда, а не только в списке.
    expect(PAGE, 'плашки пропадают при открытой программе').toContain('renderProgramStrip(p)');
  });

  it('возврат к списку не съедает несохранённую правку', () => {
    expect(PAGE, 'возврат должен отправить отложенную правку на сервер').toContain('flushPendingSaves();');
    expect(PAGE, 'программа при возврате остаётся выбранной').toContain('setListMode(true);');
  });

  it('есть переключатель «развернуть/свернуть список», и он переживает открытие программы', () => {
    expect(PAGE, 'нет переключателя списка').toContain('data-pp-action="toggle-list"');
    expect(PAGE, 'переключатель не говорит, что делает').toContain('Развернуть список');
    expect(PAGE, 'выбор оператора должен переживать открытие программы').toContain('listExpanded');
  });

  it('вверху программы — полное название и период крупной строкой', () => {
    expect(PAGE, 'нет крупного названия программы').toContain('data-pp-program-title="true"');
    expect(PAGE, 'нет крупной строки периода').toContain('data-pp-program-period="true"');
    expect(PAGE, 'в шапке нет периода с обеими датами').toContain('productionProgramPeriodLine(');
  });

  it('сводка выполнения, цвет статуса и кнопки плана остались на месте', () => {
    expect(PAGE, 'пропала сводка выполнения на плашке').toContain('Собрано');
    expect(PAGE, 'пропал цвет статуса').toContain('PROGRAM_STATUS_TONES');
    expect(PAGE, 'пропала кнопка «Добавить списком»').toContain('Добавить списком');
    expect(PAGE, 'пропала кнопка сохранения').toContain('data-pp-action="save"');
    expect(PAGE, 'пропала печать').toContain('data-pp-action="print"');
    expect(PAGE, 'пропала выгрузка в Word').toContain('data-pp-action="word"');
    expect(PAGE, 'пропала выгрузка в Excel').toContain('data-pp-action="excel"');
    expect(PAGE, 'пропал выбор программы из списка').toContain('selectProgram(p.id)');
  });

  it('управляющие кнопки — закреплённой панелью над модулем, с «+ Новый план» и переключателями видов', () => {
    expect(PAGE, 'нет верхней закреплённой панели').toContain('data-pp-top-toolbar="true"');
    expect(PAGE, 'панель не липнет при прокрутке').toContain("position: 'sticky'");
    expect(PAGE.indexOf('data-pp-top-toolbar'), 'панель должна идти до двухколоночной раскладки').toBeLessThan(
      PAGE.indexOf('gridTemplateColumns:'),
    );
    expect(PAGE, 'нет кнопки «+ Новый план» наверху').toContain('+ Новый план');
    expect(PAGE, 'нет переключателя вида списков наверху').toContain('data-pp-action="toggle-catalog"');
    expect(PAGE, 'нет переключателя «развернуть/свернуть» наверху').toContain('data-pp-action="toggle-list"');
  });
});
