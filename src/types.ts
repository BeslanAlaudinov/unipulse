// A type is stable across transfers. More than one symptom can describe a type.
const families: [string, Record<string,string>][] = [
  ['Техника и оборудование', {projector:'Проекторы', pc:'Компьютеры', software:'Программы', network:'Сеть и Wi-Fi', socket:'Электрика', light:'Освещение'}],
  ['Здания и помещения', {leak:'Протечки', water:'Водоснабжение', 'hot-water':'Горячая вода', chairs:'Мебель', window:'Окна', heat:'Отопление'}],
  ['Документы', {academic:'Академический отпуск', transcript:'Справки', certificate:'Справки', transfer:'Перевод'}],
  ['Учебный процесс', {relocation:'Аудитории', 'room-clash':'Аудитории', exam:'Зачёты', timetable:'Расписание', materials:'Учебные материалы'}],
  ['Цифровые сервисы', {login:'Вход в UComplex', password:'Доступ к UComplex', portal:'Доступность UComplex', 'course-file':'Файлы курсов'}],
  ['Выплаты и поддержка', {money:'Стипендии', aid:'Материальная помощь'}],
  ['Библиотека', {'remote-library':'Удалённый доступ', book:'Электронные пособия', return:'Возврат книг'}],
  ['Наука', {seminar:'Семинары', conference:'Конференции', deadline:'Конкурсы'}],
  ['Студенческая среда', {calendar:'События', projects:'Проекты', study:'Рабочие места', charge:'Зарядные станции'}],
  ['Питание', {'meal-pay':'Оплата', 'meal-line':'Очереди'}],
]
export const taxonomy = new Map(families.flatMap(([category,types]) =>
  Object.entries(types).map(([key,type])=>[key,{category,type}] as const)))
export function classifyType(key:string){
  return taxonomy.get(key) ?? {category:'Требуют классификации',type:'Без типа'}
}
