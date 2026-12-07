const english = {
  label: 'Schedule',
  placeholder: 'Choose date and time',
  timezone: 'Timezone:',
  time: 'Time',
  hour: 'In an hour',
  tomorrow: 'Tomorrow morning',
  suggested: 'Next best time',
  clear: 'Clear',
  cancel: 'Cancel',
  apply: 'Apply',
  previousMonth: 'Previous month',
  nextMonth: 'Next month',
  today: 'Today',
  invalidTime: 'Choose a valid date and time. This clock time may not exist in the selected timezone.',
  invalidMinimum: 'The earliest allowed time is invalid.',
  invalidMaximum: 'The latest allowed time is invalid.',
  beforeMinimum: 'Choose a time at or after the earliest allowed time.',
  afterMaximum: 'Choose a time at or before the latest allowed time.',
  invalidTimezone: 'Choose a valid workspace timezone.',
  minuteIncrement: 'Choose a time matching the minute increment.',
}

const spanish: typeof english = {
  label: 'Programar',
  placeholder: 'Elige la fecha y la hora',
  timezone: 'Zona horaria:',
  time: 'Hora',
  hour: 'En una hora',
  tomorrow: 'Mañana por la mañana',
  suggested: 'Próximo mejor horario',
  clear: 'Borrar',
  cancel: 'Cancelar',
  apply: 'Aplicar',
  previousMonth: 'Mes anterior',
  nextMonth: 'Mes siguiente',
  today: 'Hoy',
  invalidTime: 'Elige una fecha y una hora válidas. Esa hora puede no existir en la zona horaria seleccionada.',
  invalidMinimum: 'La hora mínima permitida no es válida.',
  invalidMaximum: 'La hora máxima permitida no es válida.',
  beforeMinimum: 'Elige una hora igual o posterior a la mínima permitida.',
  afterMaximum: 'Elige una hora igual o anterior a la máxima permitida.',
  invalidTimezone: 'Elige una zona horaria válida.',
  minuteIncrement: 'Elige una hora que respete el intervalo de minutos.',
}

export function dateTimePickerText(locale: string): typeof english {
  return /^es(?:-|$)/i.test(locale) ? spanish : english
}
