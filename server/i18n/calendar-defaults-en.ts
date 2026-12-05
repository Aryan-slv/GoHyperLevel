/** English default texts of calendars and rental items on an English install. They stay editable in each calendar. */
export const CALENDAR_EN = {
  confirmation_subject: 'Appointment confirmed: {{calendar.name}}',
  confirmation_body:
    'Hi {{contact.first_name|there}},\n\nyour appointment “{{calendar.name}}” on {{appointment.start_text}} is confirmed.\n{{calendar.meeting_location}}\n\nManage or cancel your appointment: {{appointment.manage_url}}\n\nSee you soon!\n{{location.name}}',
  reminder_subject: 'Reminder: {{calendar.name}} on {{appointment.start_text}}',
  reminder_body: 'Hi {{contact.first_name|there}},\n\na quick reminder of your appointment on {{appointment.start_text}}.\n{{calendar.meeting_location}}\n\nCancel or reschedule: {{appointment.manage_url}}',
};

export const RENTAL_EN = {
  confirmation_subject: 'Booking confirmed: {{calendar.name}}',
  confirmation_body:
    'Hi {{contact.first_name|there}},\n\nyour booking “{{calendar.name}}” is confirmed:\n{{appointment.rental_text}}\nPick-up / arrival: {{appointment.start_text}}\n{{appointment.rental_price}}\n{{calendar.meeting_location}}\n\nView or cancel your booking: {{appointment.manage_url}}\n\nSee you soon!\n{{location.name}}',
  reminder_subject: 'Reminder: {{calendar.name}} from {{appointment.start_text}}',
  reminder_body: 'Hi {{contact.first_name|there}},\n\na quick reminder of your booking “{{calendar.name}}”:\n{{appointment.rental_text}}\nPick-up / arrival: {{appointment.start_text}}\n{{calendar.meeting_location}}\n\nView or cancel your booking: {{appointment.manage_url}}',
};

export const SMS_REMINDER_EN = 'Reminder: {{calendar.name}} on {{appointment.start_text}}. Cancel/reschedule: {{appointment.manage_url}} – {{location.name}}';

export const FOLLOWUP_EN = {
  subject: 'Thanks for your time: {{calendar.name}}',
  body: 'Hi {{contact.first_name|there}},\n\nthank you for our appointment “{{calendar.name}}” on {{appointment.start_text}}. If you have any questions, just reply to this message.\n\n{{location.name}}',
  sms_body: 'Thanks for our appointment “{{calendar.name}}” on {{appointment.start_text}}. Get in touch if you have questions. {{location.name}}',
};

export const NOSHOW_EN = {
  subject: 'Sorry we missed you',
  body: 'Hi {{contact.first_name|there}},\n\nwe didn’t catch you at your appointment “{{calendar.name}}” on {{appointment.start_text}}. You can book a new time here: {{appointment.booking_url}}\n\n{{location.name}}',
  sms_body: 'We missed you at your appointment on {{appointment.start_text}}. Book a new time: {{appointment.booking_url}} – {{location.name}}',
};
