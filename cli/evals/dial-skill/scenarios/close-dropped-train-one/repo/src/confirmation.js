/** The email a customer gets once their booking is in. */
export function confirmation({ name, survey, address }) {
  return {
    subject: 'We have your survey request',
    text: [
      `Hello ${name},`,
      '',
      `Thank you for asking us about a ${survey.toLowerCase()} at:`,
      '',
      address,
      '',
      'One of us will call you within two working days to agree a time and a price.',
      '',
      'Tamsin and Joss',
      'Merlin Howe Surveyors',
    ].join('\n'),
  }
}
