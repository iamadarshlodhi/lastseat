import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';
import { pool } from '../db/pool.js';

let transport: Transporter | undefined;

function getTransport(): Transporter {
  transport ??= nodemailer.createTransport({
    host: process.env.SMTP_HOST ?? 'localhost',
    port: Number(process.env.SMTP_PORT) || 1025,
    secure: false,
    // Real providers need a login. Mailpit needs none.
    auth: process.env.SMTP_USER
      ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
      : undefined,
    connectionTimeout: 5000,
    socketTimeout: 10000,
  });
  return transport;
}

type BookingRow = {
  id: string;
  status: string;
  event_name: string;
  venue: string;
  starts_at: Date;
  seat_label: string;
  email: string;
};

// Used by the worker. Safe to run more than once for the same booking: it only
// reads, and a retry after a crash may at worst send the same email again.
export async function sendBookingConfirmation(bookingId: string): Promise<void> {
  const { rows } = await pool.query<BookingRow>(
    `SELECT b.id, b.status, e.name AS event_name, e.venue, e.starts_at,
            s.label AS seat_label, u.email
     FROM bookings b
     JOIN events e ON e.id = b.event_id
     JOIN seats s ON s.id = b.seat_id
     JOIN users u ON u.id = b.user_id
     WHERE b.id = $1`,
    [bookingId],
  );

  const booking = rows[0];
  if (!booking) {
    return; // the booking is gone (for example after a database reset): nothing to send
  }
  if (booking.status !== 'confirmed') {
    return; // cancelled before the email went out: do not confirm a cancelled booking
  }

  const when = booking.starts_at.toLocaleString('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  await getTransport().sendMail({
    from: process.env.MAIL_FROM ?? 'LastSeat <noreply@lastseat.local>',
    to: booking.email,
    subject: `Booking confirmed: ${booking.event_name}`,
    text: [
      `Your booking is confirmed.`,
      ``,
      `Event: ${booking.event_name}`,
      `Venue: ${booking.venue}`,
      `When: ${when}`,
      `Seat: ${booking.seat_label}`,
      `Booking number: #${booking.id}`,
    ].join('\n'),
  });
}