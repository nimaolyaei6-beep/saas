import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateEventDto, UpdateEventDto } from '../../src/events/dto/event.dto.js';
import { CreateSessionDto, UpdateSessionDto } from '../../src/sessions/dto/session.dto.js';
import { CreateTimeSlotDto, UpdateTimeSlotDto } from '../../src/time-slots/dto/time-slot.dto.js';
import { SeatInputDto, UpdateVenueDto } from '../../src/venues/dto/venue.dto.js';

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

  it('TimeSlot DTOs reject invalid time strings and explicit null values', async () => {
    expect(
      await expectErrorProps(CreateTimeSlotDto, {
        startsAt: '25:00',
        endsAt: '16:99',
        isActive: null,
      }),
    ).toEqual(expect.arrayContaining(['startsAt', 'endsAt', 'isActive']));

    expect(await expectErrorProps(UpdateTimeSlotDto, { startsAt: null })).toContain('startsAt');
    expect(await expectErrorProps(UpdateTimeSlotDto, { endsAt: null })).toContain('endsAt');
    expect(await expectErrorProps(UpdateTimeSlotDto, { isActive: null })).toContain('isActive');
  });

  it('SeatInputDto rejects seatNumber <= 0 and non-integer seatNumber', async () => {
    expect(await expectErrorProps(SeatInputDto, { rowLabel: 'A', seatNumber: 0 })).toContain(
      'seatNumber',
    );
    expect(await expectErrorProps(SeatInputDto, { rowLabel: 'A', seatNumber: -2 })).toContain(
      'seatNumber',
    );
    expect(await expectErrorProps(SeatInputDto, { rowLabel: 'A', seatNumber: 1.5 })).toContain(
      'seatNumber',
    );
    expect(await expectErrorProps(SeatInputDto, { rowLabel: 'A', seatNumber: 1 })).toEqual([]);
  });
});
