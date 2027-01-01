import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateEventDto, UpdateEventDto } from '../../src/events/dto/event.dto.js';
import { PublicEventQueryDto } from '../../src/events/dto/public-event-query.dto.js';
import { CreateSessionDto, UpdateSessionDto } from '../../src/sessions/dto/session.dto.js';
import { CreateTimeSlotDto, UpdateTimeSlotDto } from '../../src/time-slots/dto/time-slot.dto.js';
import {
  ReplaceSeatsDto,
  SeatInputDto,
  UpdateVenueDto,
} from '../../src/venues/dto/venue.dto.js';

const VENUE_ID = '11111111-1111-4111-8111-111111111111';
const SLOT_ID = '22222222-2222-4222-8222-222222222222';

async function expectErrorProps(cls: new () => object, payload: Record<string, unknown>) {
  const instance = plainToInstance(cls, payload);
  const errors = await validate(instance);
  return errors.map((e) => e.property);
}

describe('DTO validation (optional vs nullable)', () => {
  it('UpdateEventDto allows omitted title/description, allows description: null, and rejects title: null & category: null', async () => {
    expect(await expectErrorProps(UpdateEventDto, {})).toEqual([]);
    expect(await expectErrorProps(UpdateEventDto, { title: 'Valid Event' })).toEqual([]);
    expect(await expectErrorProps(UpdateEventDto, { description: null })).toEqual([]);
    expect(await expectErrorProps(UpdateEventDto, { description: 'Updated desc' })).toEqual([]);

    expect(await expectErrorProps(UpdateEventDto, { title: null })).toContain('title');
    expect(await expectErrorProps(UpdateEventDto, { category: null })).toContain('category');
  });

  it('CreateEventDto rejects explicit null description and requires title/category', async () => {
    expect(
      await expectErrorProps(CreateEventDto, {
        title: 'Launch Event',
        category: 'CONCERT',
        description: null,
      }),
    ).toContain('description');
  });

  it('UpdateVenueDto allows omitted fields and description: null, rejects null on non-nullable fields', async () => {
    expect(await expectErrorProps(UpdateVenueDto, {})).toEqual([]);
    expect(await expectErrorProps(UpdateVenueDto, { description: null })).toEqual([]);
    expect(await expectErrorProps(UpdateVenueDto, { name: null })).toContain('name');
    expect(await expectErrorProps(UpdateVenueDto, { city: null })).toContain('city');
    expect(await expectErrorProps(UpdateVenueDto, { address: null })).toContain('address');
    expect(await expectErrorProps(UpdateVenueDto, { isActive: null })).toContain('isActive');
  });

  it('Session DTOs reject invalid dates, negative/non-numeric prices, and explicit null PATCH fields', async () => {
    expect(
      await expectErrorProps(CreateSessionDto, {
        venueId: VENUE_ID,
        timeSlotId: SLOT_ID,
        sessionDate: '30-12-2026',
        ticketPrice: '-500',
      }),
    ).toEqual(expect.arrayContaining(['sessionDate', 'ticketPrice']));

    expect(
      await expectErrorProps(CreateSessionDto, {
        venueId: VENUE_ID,
        timeSlotId: SLOT_ID,
        sessionDate: '2026-12-30',
        ticketPrice: '12.50',
      }),
    ).toContain('ticketPrice');

    expect(await expectErrorProps(UpdateSessionDto, { venueId: null })).toContain('venueId');
    expect(await expectErrorProps(UpdateSessionDto, { timeSlotId: null })).toContain('timeSlotId');
    expect(await expectErrorProps(UpdateSessionDto, { sessionDate: null })).toContain('sessionDate');
    expect(await expectErrorProps(UpdateSessionDto, { ticketPrice: null })).toContain('ticketPrice');
  });

  it('TimeSlot DTOs accept strict 24-hour HH:mm and reject seconds, whitespace, invalid values, malformed formats, and null', async () => {
    for (const [startsAt, endsAt] of [
      ['00:00', '00:01'],
      ['14:00', '16:00'],
      ['16:00', '18:00'],
      ['22:30', '23:59'],
    ]) {
      expect(await expectErrorProps(CreateTimeSlotDto, { startsAt, endsAt })).toEqual([]);
      expect(await expectErrorProps(UpdateTimeSlotDto, { startsAt, endsAt })).toEqual([]);
    }

    for (const invalidTime of [
      '14:00:00',
      '09:15:30',
      ' 14:00',
      '14:00 ',
      ' 14:00 ',
      '24:00',
      '25:00',
      '16:60',
      '16:99',
      '14:5',
      '9:00',
      '1400',
      'bad',
      '',
    ]) {
      expect(
        await expectErrorProps(CreateTimeSlotDto, {
          startsAt: invalidTime,
          endsAt: invalidTime,
        }),
      ).toEqual(expect.arrayContaining(['startsAt', 'endsAt']));

      expect(await expectErrorProps(UpdateTimeSlotDto, { startsAt: invalidTime })).toContain(
        'startsAt',
      );
      expect(await expectErrorProps(UpdateTimeSlotDto, { endsAt: invalidTime })).toContain(
        'endsAt',
      );
    }

    expect(
      await expectErrorProps(CreateTimeSlotDto, {
        startsAt: '14:00',
        endsAt: '16:00',
        isActive: null,
      }),
    ).toContain('isActive');
    expect(await expectErrorProps(UpdateTimeSlotDto, { startsAt: null })).toContain('startsAt');
    expect(await expectErrorProps(UpdateTimeSlotDto, { endsAt: null })).toContain('endsAt');
    expect(await expectErrorProps(UpdateTimeSlotDto, { isActive: null })).toContain('isActive');
  });

  it('SeatInputDto enforces PostgreSQL INTEGER bounds (1..2147483647)', async () => {
    expect(await expectErrorProps(SeatInputDto, { rowLabel: 'A', seatNumber: 1 })).toEqual([]);
    expect(
      await expectErrorProps(SeatInputDto, { rowLabel: 'A', seatNumber: 2_147_483_647 }),
    ).toEqual([]);

    for (const invalidSeatNumber of [0, -2, 1.5, 2_147_483_648]) {
      expect(
        await expectErrorProps(SeatInputDto, { rowLabel: 'A', seatNumber: invalidSeatNumber }),
      ).toContain('seatNumber');
    }
  });

  it('ReplaceSeatsDto allows 5,000 seats and rejects 5,001 seats', async () => {
    const seats5000 = Array.from({ length: 5_000 }, (_, i) => ({
      rowLabel: 'A',
      seatNumber: i + 1,
    }));
    expect(await expectErrorProps(ReplaceSeatsDto, { seats: seats5000 })).toEqual([]);

    const seats5001 = Array.from({ length: 5_001 }, (_, i) => ({
      rowLabel: 'A',
      seatNumber: i + 1,
    }));
    expect(await expectErrorProps(ReplaceSeatsDto, { seats: seats5001 })).toContain('seats');
  });

  it('PublicEventQueryDto validates optional YYYY-MM-DD calendar dates for fromDate and toDate', async () => {
    expect(await expectErrorProps(PublicEventQueryDto, {})).toEqual([]);
    expect(await expectErrorProps(PublicEventQueryDto, { fromDate: '2027-01-05' })).toEqual([]);
    expect(await expectErrorProps(PublicEventQueryDto, { toDate: '2027-01-20' })).toEqual([]);
    expect(
      await expectErrorProps(PublicEventQueryDto, {
        fromDate: '2028-02-29',
        toDate: '2028-03-01',
      }),
    ).toEqual([]);

    for (const invalidDate of [
      '2027-1-5',
      '05-01-2027',
      '2027/01/05',
      '2027-01-05T00:00:00Z',
      ' 2027-01-05',
      '2027-01-05 ',
      '2027-02-29',
      '2027-02-30',
      '2027-04-31',
      '2027-13-01',
      '2027-00-10',
      '',
      null,
      20270105,
    ]) {
      expect(await expectErrorProps(PublicEventQueryDto, { fromDate: invalidDate })).toContain(
        'fromDate',
      );
      expect(await expectErrorProps(PublicEventQueryDto, { toDate: invalidDate })).toContain(
        'toDate',
      );
    }
  });
});
