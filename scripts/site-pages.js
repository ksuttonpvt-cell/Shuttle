#!/usr/bin/env node
// Builds the website's "Who uses it" and "Who it's for" pages (site/for-*.html and
// site/*-shuttle.html) from the text below, with one shared layout. After changing the text, run:
//   node scripts/site-pages.js
// Each page has its own title, description, address and questions, so Google can match it to
// what people search for ("hotel shuttle software", "shuttle driver app"…).
const fs = require('node:fs');
const path = require('node:path');

const SITE = path.join(__dirname, '..', 'site');
const BASE = 'https://turaslubtha.com/';
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// ---------- pictures ----------
const shot = {
  desk: (alt) => ({ kind: 'laptop', light: 'desk-light.jpg', dark: 'desk-dark.jpg', w: 2560, h: 1600, alt: alt || 'The front desk: book a ride and the shuttle queue' }),
  bdc: (alt) => ({ kind: 'laptop', light: 'bdc-light.jpg', dark: 'bdc-dark.jpg', w: 2560, h: 1600, alt: alt || 'Customer calls: find a customer and see their van' }),
  map: (alt) => ({ kind: 'laptop', light: 'mapmode-light.jpg', dark: 'mapmode-dark.jpg', w: 2560, h: 1600, alt: alt || 'Map mode: every van live, with the queue and drivers on top' }),
  driver: (alt) => ({ kind: 'phone', light: 'driver-light.jpg', dark: 'driver-dark.jpg', w: 780, h: 1688, alt: alt || 'The driver app: the next stop and one big button' }),
  team: (alt) => ({ kind: 'phone', light: 'team-light.jpg', dark: 'team-dark.jpg', w: 780, h: 1688, alt: alt || 'The Team tab: every van on a map, with a call button for each driver' }),
  track: (alt) => ({ kind: 'phone', light: 'track-light.jpg', dark: 'track-dark.jpg', w: 780, h: 1688, alt: alt || 'The customer tracking link: the van on a live map, minutes away' }),
  lanes: (alt) => ({ kind: 'laptop', light: 'lanes-light.jpg', dark: 'lanes-dark.jpg', w: 2560, h: 1600, alt: alt || 'Who has what: a column for each driver, and the rides waiting for one' }),
  simpleDesk: (alt) => ({ kind: 'laptop', light: 'simpledesk-light.jpg', dark: 'simpledesk-dark.jpg', w: 2560, h: 1600, alt: alt || 'The simple desk: Pick up, Drop off, and today’s rides in plain words' }),
  start: (alt) => ({ kind: 'laptop', light: 'start-light.jpg', dark: 'start-dark.jpg', w: 2560, h: 1600, alt: alt || 'Getting started: the first-day steps, two of six done' }),
  kiosk: (alt) => ({ kind: 'tablet', light: 'kiosk-start.jpg', dark: 'kiosk-start.jpg', w: 1230, h: 1770, alt: alt || 'The lobby kiosk: Take me somewhere, or Pick me up later' }),
  kioskIdle: (alt) => ({ kind: 'tablet', light: 'kiosk-idle.jpg', dark: 'kiosk-idle.jpg', w: 1230, h: 1770, alt: alt || 'The kiosk while nobody is using it: the live map and a slide' }),
};
const pic = (s, lazy = true) => {
  const img = (f, cls) => `<img${cls ? ` class="${cls}"` : ''} src="img/shots/${f}" alt="${esc(s.alt)}" width="${s.w}" height="${s.h}"${lazy ? ' loading="lazy"' : ''} decoding="async">`;
  const inner = s.light === s.dark ? img(s.light) : img(s.light, 'for-light') + img(s.dark, 'for-dark');
  return `<div class="${s.kind}">${inner}</div>`;
};

// ---------- the pages ----------
// who: "role" (Who uses it) or "biz" (Who it's for). seat: the live demo seat to open.
const PAGES = [
  {
    file: 'for-drivers.html', who: 'role', card: 'Drivers', icon: 'van', line: 'One next stop, one big button.',
    title: 'Shuttle driver app · Turas Lúbtha',
    desc: 'A shuttle driver app for Android and iPhone: one clear next stop, one big button for what\'s next, new rides nearby to take or pass, breaks, and it keeps working with a bad signal.',
    kicker: 'For your drivers', h1: 'A driver app that only asks <em>one thing at a time.</em>',
    lead: 'Your drivers see the next stop, with Navigate, Call and Text, and one big button for what happens next. No dispatcher on the radio, no paper list on the dash.',
    seat: 'driver', pics: [shot.driver(), shot.team()],
    day: [
      ['Start the shift', 'Pick the van, tick the quick pre-shift checklist, and location sharing starts by itself.'],
      ['Follow the next stop', 'On the way, I\'m here, on board, done. The customer gets a text at each step, so they\'re ready at the curb.'],
      ['Take a ride nearby', 'New rides pop up for the closest free driver to take or pass, so the desk doesn\'t have to hand them out.'],
      ['Wrap up', 'End the shift and see the day: rides, miles and hours. Anything still open goes back in the queue.'],
    ],
    feats: [
      ['One big button', 'The next step is always the biggest thing on the screen, made to be tapped once you\'ve parked.'],
      ['Works with a bad signal', 'Taps are saved on the phone and sent in order when the signal comes back.'],
      ['Breaks and lunch', 'Tap On break: no rides are offered and the desk sees when you\'ll be back.'],
      ['The Team tab', 'Every van on a map and a call button for each driver, for when someone needs a hand.'],
      ['Report a problem', 'Damage, a breakdown or an accident, with photos straight from the camera.'],
      ['Tips, if the business allows', 'Drivers can add their own Venmo, Cash App or PayPal. Customers see it after the ride, and the money goes straight to the driver.'],
      ['See who\'s free', 'A line on Today shows the other drivers on shift (free now, 2 rides, free about 10:40) and how many rides are waiting.'],
      ['Loop routes', 'Driving a fixed loop? Pick it on Today, and riders at the stops see your van coming.'],
    ],
    faq: [
      ['Do drivers need a special phone?', 'No. Any Android phone or iPhone works. Drivers can install the app or use it in the browser.'],
      ['Does it use a lot of battery?', 'Location is shared only while the driver is on shift, and it stops when the shift ends.'],
      ['Can drivers see customers\' ratings of them?', 'No. Customer ratings are only for managers.'],
    ],
  },
  {
    file: 'for-front-desk.html', who: 'role', card: 'Front desk', icon: 'list', line: 'Book a ride in four taps.',
    title: 'Shuttle booking for service advisors and front desks · Turas Lúbtha',
    desc: 'Book a customer shuttle ride in four taps from the service desk or hotel front desk. The queue sorts itself, a busy meter shows the wait, and customers get a tracking link.',
    kicker: 'For the front desk and service advisors', h1: 'Book the shuttle <em>without leaving the conversation.</em>',
    lead: 'While the customer is standing at your counter: where they\'re going, when, their name and number. Four taps and they\'re in the queue, with a text to follow the van.',
    seat: 'front', pics: [shot.desk(), shot.lanes(), shot.simpleDesk()],
    day: [
      ['Check the wait', 'The busy meter says how long a new ride would wait right now, so you can give an honest answer.'],
      ['Book it', 'Pick up or drop off, the address, the time and the customer. Returning customers fill in from their phone number.'],
      ['Send the link', 'The customer gets a text with a live map, or scans a QR code on your screen.'],
      ['Follow your customers', 'Your own customers\' rides are marked, so you can answer "where\'s my ride?" at a glance.'],
    ],
    feats: [
      ['A queue that sorts itself', 'On board and late rides first, then urgent ones, then the soonest.'],
      ['Book ahead', 'Rides for later today or tomorrow: "pick her up when the car is ready."'],
      ['Urgent, with a reason', 'Mark a ride urgent ("flight at 9") and it moves up the queue.'],
      ['Drop-off wait', 'Optional: drop offs leave a few minutes after booking, so the van fills up.'],
      ['Assign or leave it', 'Pick a driver yourself, or let the closest free driver take it.'],
      ['Your name on everything', 'The texts and tracking page show your business, not ours.'],
      ['Who has what', 'One column per driver with their rides in order, plus the rides still waiting, so three advisors and two drivers never double up.'],
      ['A simple desk, too', 'Just Pick up or Drop off, a name and an address, and today\'s rides in plain words. No map. Anyone can switch to it.'],
    ],
    faq: [
      ['Do advisors need training?', 'Most people book their first ride in under a minute. Everything on the screen says what it does.'],
      ['Can customers book their own ride?', 'Yes: with a link or QR code, or at a lobby kiosk. Those rides land in the same queue.'],
      ['Does it work on a tablet at the counter?', 'Yes. It works on any computer, tablet or phone with a web browser.'],
      ['Is there a simpler screen for people who only book rides?', 'Yes. The simple desk has two big buttons, a few boxes and today\'s rides. On the Free plan it\'s the front desk.'],
    ],
  },
  {
    file: 'for-bdc.html', who: 'role', card: 'BDC and phones', icon: 'phone', line: '"Where\'s my shuttle?" in one search.',
    title: 'Shuttle scheduling for the BDC and phone team · Turas Lúbtha',
    desc: 'For the BDC and phone team: find any customer\'s shuttle ride in one search, see the van live, book for an advisor, plan tomorrow\'s rides and send confirmation texts.',
    kicker: 'For the BDC and phone team', h1: 'Answer <em>"where\'s my shuttle?"</em> before they finish asking.',
    lead: 'Type a name or phone number and you see the ride, the van on the map and how far out it really is. Book a new ride for any advisor, with their name on it.',
    seat: 'bdc', pics: [shot.bdc()],
    day: [
      ['Find the customer', 'Search by name or phone number across today\'s rides and anything booked ahead.'],
      ['Tell them honestly', 'See the van live and how many stops are before theirs.'],
      ['Book for an advisor', 'The ride carries the advisor\'s name, so the desk knows who it\'s for.'],
      ['Plan tomorrow', 'Fill in tomorrow\'s appointments on one sheet, then send confirmation texts. A YES reply confirms the ride.'],
    ],
    feats: [
      ['One search', 'Name or phone number, today and booked ahead, in one box.'],
      ['Text the link on the call', 'Send the tracking link while the customer is still on the phone.'],
      ['A call list', 'Who to call to confirm, with Confirmed, Left message and No answer buttons.'],
      ['Needs attention', 'Late rides and rides with no driver show at the top.'],
      ['Numbers that matter', 'How many rides, how long people waited, and how many were confirmed.'],
      ['Calls through your number', 'Optional: call and text customers from your business number, not personal phones.'],
    ],
    faq: [
      ['Do we need a separate phone system?', 'No. Staff can call from their own phone, Google Voice or Zoom, or connect a business number for calls and texts.'],
      ['Can the BDC see the driver\'s location?', 'Yes, while the driver is on shift, on the same live map as the desk.'],
    ],
  },
  {
    file: 'for-managers.html', who: 'role', card: 'Managers', icon: 'map', line: 'Every van, every ride, every report.',
    title: 'Shuttle dispatch and fleet tracking for managers · Turas Lúbtha',
    desc: 'Shuttle dispatch software for managers: every van live on a map, a queue that sorts itself, driver schedules and timesheets, van care, customer ratings and cost per ride reports.',
    kicker: 'For managers', h1: 'The whole shuttle <em>on one screen.</em>',
    lead: 'Map mode shows every van moving live with the queue and drivers floating on top. Behind it: schedules, timesheets, van care, ratings and the reports you need to run it well.',
    seat: 'manager', pics: [shot.map(), shot.start()],
    day: [
      ['Morning', 'See who\'s on today, which vans are ready, and anything booked ahead.'],
      ['All day', 'Watch the queue sort itself. Step in only when something needs you: a late ride or a van out of service.'],
      ['Evening', 'A daily email: rides, late and no-shows, the busiest hour, ratings and anything that needs a look.'],
      ['Month end', 'A one-page PDF: rides, on time, drivers and cost per ride, ready for the GM or owner.'],
    ],
    feats: [
      ['Map mode', 'Full-screen map with Up next and Drivers floating on top. Remembers your layout.'],
      ['Driver schedule', 'A week of shifts, time off, shift swaps and staffing suggestions.'],
      ['Timesheets', 'Hours worked next to the schedule, breaks taken out, with a CSV for payroll.'],
      ['Van care', 'Miles per van and service reminders: oil changes, or tire rotations for electric vans.'],
      ['Customer ratings', 'Customers rate the ride; low ratings alert you. Drivers never see them.'],
      ['Book rides yourself', 'A New ride button on your Overview, with the same steps as the front desk.'],
      ['Papers and reminders', 'Licenses, insurance, registration and permits, with reminders before they run out and an insurance packet in one click.'],
      ['Repairs and van costs', 'Log repairs, tires and washes. They\'re added to cost per ride.'],
      ['Safe driving', 'Speeding flagged per driver from the van\'s location, so you can talk about it early.'],
      ['Switch off what you don\'t use', 'Every feature can be turned off for your team, any time.'],
    ],
    faq: [
      ['How many vans and drivers can we have?', 'From one van on the free plan up to large fleets. Pick a plan, or add vans and drivers one at a time.'],
      ['Can I share a live map with someone outside?', 'Yes: watch-only map links that run out after a few hours, with no customer names or addresses.'],
      ['Where is our data kept?', 'Each business has its own separate database, backed up every day.'],
      ['How do we get started?', 'A Getting started list on your Overview walks you through it: your place on the map, a van, a driver, a first shift and a test ride. Each step ticks itself off.'],
    ],
  },
  {
    file: 'for-customers.html', who: 'role', card: 'Your customers', icon: 'pin', line: 'A text with the van on a live map.',
    title: 'Customer shuttle tracking by text · Turas Lúbtha',
    desc: 'Customers get a text with a link: the shuttle on a live map, minutes away, the driver and the plate. They can say they\'re running late, change the time or cancel. Nothing to download.',
    kicker: 'For your customers', h1: 'They watch the van <em>come to them.</em>',
    lead: 'A text with a link is all it takes. The van on a live map, minutes away, the driver\'s name and photo, and the plate. Nothing to download, in English or Spanish.',
    seat: 'customer', pics: [shot.track()],
    day: [
      ['Booked', 'A text with the time and a link to follow the ride.'],
      ['On the way', 'The van on the map, with how many stops are before theirs.'],
      ['Your shuttle is here', 'A text when the driver arrives, with how long they can wait.'],
      ['Done', 'A quick star rating, and a tip for the driver if the business allows it.'],
    ],
    feats: [
      ['Nothing to install', 'It\'s a web page. Works on any phone.'],
      ['Running late or need to cancel?', 'One tap from the link. The desk and driver are told right away.'],
      ['Change the time', 'Customers can pick a new time inside your shuttle hours.'],
      ['Your car is ready', 'Text customers when their car is ready; a READY reply books the ride back.'],
      ['English and Spanish', 'The page and the texts, in the customer\'s language.'],
      ['Your name, not ours', 'Your logo, colors and phone number on the page.'],
    ],
    faq: [
      ['Do customers need an account?', 'No. The link in the text is all they need.'],
      ['Is their information shown to anyone else?', 'No. The tracking page shows only their own ride, and customer details are cleared after a set number of days.'],
    ],
  },
  {
    file: 'lobby-kiosk.html', who: 'role', card: 'Lobby kiosk', icon: 'tablet', line: 'Customers book their own ride.',
    title: 'Self-serve shuttle kiosk for your lobby · Turas Lúbtha',
    desc: 'A self-serve shuttle kiosk on any tablet: customers book their own ride in your lobby and get a tracking link, with a live map, your branding, slides, check-in and ratings.',
    kicker: 'Lobby kiosk', h1: 'Customers book their own ride, <em>right in your lobby.</em>',
    lead: 'Put any tablet on the counter. Customers tap where they\'re going, type a name and number, and they\'re in the queue with a tracking link. Your desk keeps working.',
    seat: 'kiosk', pics: [shot.kiosk(), shot.kioskIdle()],
    day: [
      ['Waiting', 'A live map with your vans, the next shuttle time, and your slides for specials and hours.'],
      ['Booking', 'Take me somewhere, or Pick me up later. Popular places are one tap away.'],
      ['Checking in', 'Already booked? Customers check in so the driver knows they\'re ready.'],
      ['Thank you', 'A star rating, a coupon code or your own message.'],
    ],
    feats: [
      ['Any tablet', 'An iPad or any Android tablet. If the internet drops, it shows how to book from a phone.'],
      ['Your look', 'Logo, colors, lettering, light or dark.'],
      ['Slides and a banner', 'For specials and holiday hours, each with start and end dates.'],
      ['A ride board', 'Who\'s next and which van is coming, with first names only.'],
      ['Safe by design', 'It only books rides. It can\'t see other customers or anything else.'],
      ['Tablet health', 'See if a kiosk is online, charging and how many rides it booked.'],
    ],
    faq: [
      ['What does the kiosk cost?', 'It\'s an add-on per kiosk, on any plan. Bring any tablet.'],
      ['Can someone mess with the tablet?', 'The kiosk page only books rides and shows first names. It has no menus to other pages.'],
    ],
  },
  // ---------- Who it's for ----------
  {
    file: 'dealership-shuttle.html', who: 'biz', kind: 'dealership', card: 'Car dealerships', icon: 'car', line: 'For the service drive, advisors and the BDC.',
    title: 'Dealership shuttle software for the service department · Turas Lúbtha',
    desc: 'Customer shuttle software for car dealership service departments: advisors book in seconds, the BDC answers "where\'s my shuttle?", customers track the van, and managers see every van live.',
    kicker: 'For car dealerships', h1: 'A service shuttle that <em>keeps the drive moving.</em>',
    lead: 'Advisors book rides while they write up the repair order. The BDC answers shuttle calls in one search. Customers follow the van by text, and your CSI shows it.',
    seat: 'front', pics: [shot.desk('The service desk: book a ride and the shuttle queue'), shot.driver()],
    day: [
      ['7:30 AM drop-off rush', 'Advisors book rides home and to work as customers drop their cars. The busy meter warns when the wait gets long.'],
      ['Mid-morning', 'The BDC fields "where\'s my shuttle?" calls and books rides for advisors.'],
      ['Car\'s ready', 'Text the customer that their car is ready. A READY reply books the ride back.'],
      ['End of day', 'A daily email: rides, waits, late pickups and ratings.'],
    ],
    feats: [
      ['Advisor, BDC and manager screens', 'Each sees just what they need, with their name on the rides they book.'],
      ['Parts runs', 'Optional add-on: deliveries to shops on timed runs, with photo proof. Drivers can carry a part on the way.'],
      ['Cost per ride', 'Your cost per mile and drivers\' pay make a cost per ride, by week or month.'],
      ['Your dealership\'s look', 'Your logo and colors on the texts, tracking page and kiosk.'],
      ['Import your vehicle list', 'Bring in your vans from your dealership\'s vehicle list file.'],
      ['Electric vans', 'Charging logs and tire rotation reminders made for EVs.'],
    ],
    faq: [
      ['Does it work with our DMS?', 'It runs on its own, so there\'s nothing to connect. Import your vans from a vehicle list file.'],
      ['Several rooftops?', 'The Group plan covers several stores and bigger fleets.'],
      ['How fast can we start?', 'Most dealerships are running the same day: add your vans and drivers, then book the first ride.'],
    ],
  },
  {
    file: 'hotel-shuttle.html', who: 'biz', kind: 'hotel', card: 'Hotels', icon: 'bed', line: 'Airport runs and local trips for guests.',
    title: 'Hotel shuttle software for airport and local rides · Turas Lúbtha',
    desc: 'Hotel shuttle software: the front desk books airport runs and local trips, guests follow the van by text, a lobby kiosk lets guests book themselves, and managers see every van live.',
    kicker: 'For hotels', h1: 'Airport runs and local rides, <em>without the guesswork.</em>',
    lead: 'The front desk books a ride in seconds. Guests get a text to follow the van, and a kiosk in the lobby lets them book their own ride to the airport, the convention center or dinner.',
    seat: 'kiosk', pics: [shot.kiosk('The lobby kiosk: guests book their own ride'), shot.track()],
    day: [
      ['Early flights', 'Book airport runs the night before. Guests get a confirmation text with the time.'],
      ['Lobby', 'Guests book local rides at the kiosk, with popular places one tap away.'],
      ['Pickups', 'Guests coming back text or tap their link. The driver sees the next stop on their phone.'],
      ['Reports', 'Rides by hour, wait times and guest ratings.'],
    ],
    feats: [
      ['Popular places', 'The airport, the convention center and local favorites, one tap away.'],
      ['English and Spanish', 'For guests, on the kiosk, the texts and the tracking page.'],
      ['Group rides', 'Book for several people. Seats per van are counted.'],
      ['Your hotel\'s look', 'Your logo and colors on everything guests see.'],
      ['Busy times', 'The wait time on every screen and the kiosk goes up by itself when it\'s busy.'],
      ['Breaks and shifts', 'Driver schedules, breaks and timesheets for payroll.'],
      ['Airport pickups', 'Add the flight to the ride. Guests tap "getting bags" or "at the curb, door 3" on their link, so the driver knows where to stop.'],
      ['Loop routes', 'A fixed loop downtown or to the convention center, with a live map guests open from a sign at each stop.'],
      ['Airport trip count', 'Trips to the airport each month, by van, next to any airport access fees.'],
      ['Crew car log', 'Lend a car to a flight crew or a guest and see who has it and when it\'s due back.'],
    ],
    faq: [
      ['Can guests book without an app?', 'Yes, at the lobby kiosk or with a link or QR code. Nothing to install.'],
      ['Does it work for a single van?', 'Yes. The free plan covers one van to get started.'],
    ],
  },
  {
    file: 'body-shop-shuttle.html', who: 'biz', kind: 'bodyshop', card: 'Body shops', icon: 'wrench', line: 'Rides home now, and back when it\'s fixed.',
    title: 'Courtesy shuttle software for body shops and collision centers · Turas Lúbtha',
    desc: 'Courtesy shuttle software for body shops and collision centers: a ride home or to work when the car comes in, and a text with a READY reply when the repair is done.',
    kicker: 'For body shops and collision centers', h1: 'A ride home today, <em>and back when it\'s fixed.</em>',
    lead: 'Repairs take days, not hours. Drop customers at home or work when the car comes in, and bring them back with one text when it\'s ready.',
    seat: 'front', pics: [shot.desk(), shot.track()],
    day: [
      ['Car comes in', 'Book a drop off home or to work while you write the estimate.'],
      ['During the repair', 'Nothing to track by hand. The customer\'s number is saved with the ride.'],
      ['Car\'s ready', 'One text: "your car is ready, reply READY for a ride." The reply books it.'],
      ['Pickup', 'The customer follows the van, and the driver knows exactly where to go.'],
    ],
    feats: [
      ['Car\'s ready text', 'With a READY reply that books the ride back by itself.'],
      ['Book ahead', 'For a pickup when the car will be done.'],
      ['Returning customers', 'Type a phone number and their details fill in.'],
      ['A ride, not a rental', 'Keep customers moving without handing out a car.'],
      ['Ratings', 'Customers rate the ride, and you hear about it before a review site does.'],
      ['Free to start', 'One van on the free plan, more when you need it.'],
    ],
    faq: [
      ['We only have one van and one driver. Is it worth it?', 'Yes. The free plan is made for one van, and texts and tracking save your front desk a lot of calls.'],
      ['Can we turn off what we don\'t need?', 'Yes. Every feature can be switched off.'],
    ],
  },
  {
    file: 'repair-shop-shuttle.html', who: 'biz', kind: 'repair', card: 'Repair and tire shops', icon: 'gauge', line: 'Wait or ride: a straight answer.',
    title: 'Shuttle software for repair and tire shops · Turas Lúbtha',
    desc: 'Shuttle software for auto repair and tire shops: tell customers honestly how long the ride wait is, book in seconds, and text a tracking link. Free for one van.',
    kicker: 'For repair and tire shops', h1: 'Wait here, or take the shuttle? <em>Give a straight answer.</em>',
    lead: 'The busy meter says how long a ride would take to start right now. Book it in seconds and text the customer a link, so your counter stays clear.',
    seat: 'front', pics: [shot.desk(), shot.driver()],
    day: [
      ['At the counter', 'Check the busy meter and tell the customer the real wait.'],
      ['Book', 'Four taps: where, when, name and number.'],
      ['On the way', 'The customer follows the van by text. No calls asking where it is.'],
      ['Back for the car', 'A car\'s ready text with a READY reply brings them back.'],
    ],
    feats: [
      ['Busy meter', 'How long a new ride would wait, right now, on every screen.'],
      ['Works on any device', 'Phone, tablet or the counter computer. Nothing to install.'],
      ['One van or several', 'Start free with one van. Add vans and drivers as you grow.'],
      ['Driver app', 'One next stop and one big button, made for busy days.'],
      ['Your shop\'s look', 'Your name, logo and colors on the texts and tracking page.'],
      ['Simple reports', 'Rides, waits and miles, with a CSV download.'],
    ],
    faq: [
      ['How much does it cost?', 'One van is free. Paid plans add vans, drivers and features; see Pricing.'],
      ['How long does setup take?', 'Minutes. A Getting started list walks you through it: your place, your van, a driver and a test ride.'],
    ],
  },
  {
    file: 'airport-parking-shuttle.html', who: 'biz', kind: 'parking', card: 'Airport parking', icon: 'plane', line: 'Lot to terminal, and back again.',
    title: 'Airport parking shuttle software · Turas Lúbtha',
    desc: 'Shuttle software for airport parking lots: book pickups from the terminal, show every van live, give drivers one next stop, and let customers follow the shuttle by text.',
    kicker: 'For airport parking', h1: 'From the lot to the terminal, <em>and back again.</em>',
    lead: 'Customers back from a trip book their pickup from the terminal, follow the van by text, and know exactly which door to go to. Drivers see one next stop at a time.',
    seat: 'manager', pics: [shot.map(), shot.track()],
    day: [
      ['Dropped at the lot', 'Book the ride to the terminal at the lot kiosk, or the attendant books it.'],
      ['Back from the trip', 'Customers book their pickup with the link from their first ride.'],
      ['At the curb', 'A "your shuttle is here" text, with the van and plate.'],
      ['All day', 'Every van live on the map, with the busiest hours in the reports.'],
    ],
    feats: [
      ['Popular places', 'Each terminal and door, one tap away.'],
      ['Busy meter', 'Wait times go up on their own when flights land together.'],
      ['Group rides', 'Seats per van are counted, so full vans aren\'t sent.'],
      ['Lot kiosk', 'A tablet at the lot for self-serve booking.'],
      ['Driver breaks', 'No rides offered on a break; the others pick them up.'],
      ['Your brand', 'Your lot\'s name and colors, not ours.'],
      ['Terminal loops', 'Run the lot-to-terminal loop with a live map riders open from a sign at each stop.'],
      ['Airport trip count', 'Each van\'s trips to the terminals each month, next to the access fees they add up to.'],
    ],
    faq: [
      ['Can customers book without an app?', 'Yes. They use a link, a QR code or the lot kiosk.'],
      ['Does it handle lots of vans?', 'Yes, from one van to a big fleet.'],
    ],
  },
  {
    file: 'shuttle-service.html', who: 'biz', kind: 'shuttle', card: 'Start a shuttle service', icon: 'route', line: 'Launch your own shuttle business.',
    title: 'Shuttle service software: start and run your own shuttle business · Turas Lúbtha',
    desc: 'Starting a shuttle service? Turas Lúbtha gives you booking links, a lobby kiosk, dispatch, a driver app and live tracking for riders from day one. Start free with one van and grow.',
    kicker: 'For new shuttle services', h1: 'Starting a shuttle service? <em>Run it like a big one from day one.</em>',
    lead: 'Whether you shuttle for local businesses, events, a neighborhood or your own customers: riders book with a link, you dispatch from one screen, drivers follow one next stop, and riders watch the van come to them.',
    seat: 'manager', pics: [shot.map(), shot.track()],
    day: [
      ['Set up', 'Add your van, your drivers and your service area. Put your name, logo and colors on it.'],
      ['Share your link', 'Riders book from a link or QR code on your flyers, website or social posts. Partner businesses can have a kiosk.'],
      ['Dispatch', 'Rides land in one queue that sorts itself, and the closest free driver gets each one.'],
      ['Grow', 'Reports show your busiest hours, miles and cost per ride, so you know when to add a van.'],
    ],
    feats: [
      ['Booking from day one', 'A ride request page with its own link and QR code, and a lobby kiosk for partner businesses.'],
      ['Your brand', 'Riders see your company name, logo and colors, not ours.'],
      ['Dispatch on one screen', 'Every van live on the map with the queue next to it.'],
      ['A driver app', 'One next stop and one big button, on any phone.'],
      ['Know your numbers', 'Rides, waits, miles, hours and cost per ride, with CSV downloads.'],
      ['Grow at your pace', 'Start free with one van. Add vans, drivers and features when you need them.'],
      ['Repeating trips', 'The same rider every weekday at 7? Set it once, and the ride is booked each day.'],
      ['Papers and reminders', 'Driver licenses, insurance and inspections in one place, with reminders before they run out.'],
    ],
    faq: [
      ['Does it charge riders for me?', 'Not today. Rides are booked and tracked here; if you charge fares, collect them the way you already do.'],
      ['Can I run shuttles for other businesses?', 'Yes. Put a kiosk or a booking link at each place you serve.'],
      ['What does it cost to start?', 'One van is free. Add more vans and features with a paid plan when you grow.'],
    ],
  },
  {
    file: 'courtesy-shuttle.html', who: 'biz', kind: 'courtesy', card: 'Any courtesy shuttle', icon: 'spark', line: 'Clinics, offices, campuses and more.',
    title: 'Courtesy shuttle software for any business · Turas Lúbtha',
    desc: 'Courtesy shuttle software for any business with a van: clinics, offices, campuses, senior living and venues. Book rides, track vans live, give drivers one next stop. Free for one van.',
    kicker: 'For any courtesy shuttle', h1: 'If you have a van and people to move, <em>it fits.</em>',
    lead: 'Clinics, offices, campuses, senior living, venues and anyone else running a courtesy shuttle. Book rides, see every van live, and let riders follow the van by text.',
    seat: 'manager', pics: [shot.map(), shot.driver()],
    day: [
      ['Book', 'Your staff, a link or a lobby kiosk. All rides land in one queue.'],
      ['Drive', 'Drivers follow one next stop with one big button.'],
      ['Ride', 'Riders follow the van by text and get a text when it\'s there.'],
      ['Review', 'Rides, waits, miles and hours in simple reports.'],
    ],
    feats: [
      ['Your words', 'Choose your type of business, and the app talks about your place, not a dealership.'],
      ['Turn off what you don\'t use', 'Keep it as simple as one van and one driver.'],
      ['English and Spanish', 'For riders, on the texts, the tracking page and the kiosk.'],
      ['Every device', 'Phones, tablets and computers. Nothing to install for riders.'],
      ['Your look', 'Your logo and colors everywhere riders see.'],
      ['Free to start', 'One van free, with more as you grow.'],
      ['Accessible rides', 'Riders can ask for a wheelchair-accessible van. Only drivers with one are offered the ride, and every request is logged.'],
      ['A simple desk', 'For whoever books rides: two big buttons, a name and an address, and today\'s rides in plain words.'],
    ],
    faq: [
      ['Is it only for car businesses?', 'No. It works for any business that gives people rides in its own vans.'],
      ['Can we try it first?', 'Yes. Open the live demo, or start free with one van.'],
    ],
  },
];

// ---------- the layout ----------
const ICON = {
  van: '<path d="M3 16V8a2 2 0 0 1 2-2h10l4 4v6"/><path d="M3 16h18"/><circle cx="7.5" cy="17.5" r="1.8"/><circle cx="16.5" cy="17.5" r="1.8"/>',
  list: '<path d="M4 6h16M4 12h16M4 18h10"/>',
  phone: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"/>',
  map: '<path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2z"/><path d="M9 4v14M15 6v14"/>',
  pin: '<path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/>',
  tablet: '<rect x="5" y="2" width="14" height="20" rx="2"/><path d="M11 18h2"/>',
  car: '<path d="M5 17h14v-5l-2-5H7l-2 5z"/><path d="M5 12h14"/><circle cx="8" cy="17" r="1.6"/><circle cx="16" cy="17" r="1.6"/>',
  bed: '<path d="M3 18V7M3 13h18v5M21 13a3 3 0 0 0-3-3h-7v3"/><circle cx="7" cy="10.5" r="1.8"/>',
  wrench: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z"/>',
  gauge: '<path d="M4 18a8 8 0 1 1 16 0"/><path d="M12 18l4-6"/>',
  plane: '<path d="M2 16l20-8-6 12-3-5z"/><path d="M13 15l-4 5"/>',
  route: '<circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="6" r="2.5"/><path d="M8.5 18H15a3.5 3.5 0 0 0 0-7H9a3.5 3.5 0 0 1 0-7h6.5"/>',
  spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
};
const icon = (k) => `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[k]}</svg>`;
const NAV = '<nav class="nav" aria-label="Sections"><a href="live.html">Live demo</a><a href="./#who">Who uses it</a><a href="./#for">Who it\'s for</a><a href="./#kiosk">Lobby kiosk</a><a href="./#pricing">Pricing</a><a href="./#questions">Questions</a></nav>';
const header = () => fs.readFileSync(path.join(SITE, 'index.html'), 'utf8').match(/<header class="top">[\s\S]*?<\/header>/)[0];
const footer = () => fs.readFileSync(path.join(SITE, 'index.html'), 'utf8').match(/<footer class="foot">[\s\S]*?<\/footer>/)[0];

const SEAT_NAME = { manager: 'the manager\'s screen', front: 'the front desk', bdc: 'the BDC', driver: 'a driver\'s phone', customer: 'a customer\'s phone', kiosk: 'the lobby kiosk' };
const KIND_NAME = { dealership: 'a dealership', hotel: 'a hotel', bodyshop: 'a body shop', repair: 'a repair shop', parking: 'an airport parking lot', shuttle: 'a shuttle service', courtesy: 'a clinic' };
const START_H = { manager: 620, front: 760, bdc: 720, driver: 760, customer: 760, kiosk: 760 };
// The live demo inside the page (live.html?embed=1). It tells the page how tall it is (js/site.js).
const liveFrame = (seat, kind) => `<iframe class="live-frame" data-live src="live.html?embed=1${kind && kind !== 'dealership' ? `&kind=${kind}` : ''}#${seat}" title="Live demo: ${esc(SEAT_NAME[seat])}" loading="lazy" style="height:${START_H[seat]}px"></iframe>`;

function cards(list, current) {
  return list.map((p) => `<a class="who-card${p.file === current ? ' on' : ''}" href="${p.file}"${p.file === current ? ' aria-current="page"' : ''}><span class="who-ic">${icon(p.icon)}</span><b>${esc(p.card)}</b><span>${esc(p.line)}</span></a>`).join('');
}

function page(p) {
  const url = BASE + p.file;
  const others = PAGES.filter((x) => x.who === p.who && x.file !== p.file);
  const ld = [
    { '@context': 'https://schema.org', '@type': 'WebPage', name: p.title, url, description: p.desc, isPartOf: { '@type': 'WebSite', name: 'Turas Lúbtha', url: BASE } },
    { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: p.faq.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) },
    { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Home', item: BASE }, { '@type': 'ListItem', position: 2, name: p.card, item: url }] },
  ];
  const pics = p.pics.length > 1 && p.pics.every((s) => s.kind === 'phone') ? `<div class="sub-pics phones">${p.pics.map((s, i) => pic(s, i > 0)).join('')}</div>`
    : `<div class="sub-pics">${p.pics.map((s, i) => pic(s, i > 0)).join('')}</div>`;
  return `<!doctype html>
<html lang="en" data-theme="light">
<head>
<!-- Built by scripts/site-pages.js: change the text there, then run node scripts/site-pages.js -->
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(p.title)}</title>
<meta name="description" content="${esc(p.desc)}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="website"><meta property="og:site_name" content="Turas Lúbtha">
<meta property="og:url" content="${url}"><meta property="og:title" content="${esc(p.title)}">
<meta property="og:description" content="${esc(p.desc)}">
<meta property="og:image" content="${BASE}img/share.png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#6d28d9">
<script>(function(){var r=document.documentElement,t;try{t=localStorage.getItem("tl-theme")}catch(e){}if(t!=="dark"&&t!=="light")t=window.matchMedia&&matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";r.dataset.theme=t;r.classList.add("js")})()</script>
<link rel="icon" href="img/icon.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap">
<link rel="stylesheet" href="css/site.css">
<script type="application/ld+json">${JSON.stringify(ld)}</script>
</head>
<body>
<a class="skip" href="#main">Skip to the page</a>
${header()}
<main id="main">
  <section class="hero sub-hero">
    <div class="wrap">
      <div>
        <nav class="crumbs" aria-label="Breadcrumb"><a href="./">Home</a> <span aria-hidden="true">›</span> <a href="./#${p.who === 'role' ? 'who' : 'for'}">${p.who === 'role' ? 'Who uses it' : 'Who it\'s for'}</a></nav>
        <span class="chip">${esc(p.kicker)}</span>
        <h1>${p.h1}</h1>
        <p class="lead">${esc(p.lead)}</p>
        <div class="ctas"><a class="btn btn-main" href="#live">See it live</a><a class="btn btn-line" href="demo.html">Book a demo</a><a class="btn btn-line" href="./#pricing">Start free</a></div>
      </div>
      ${pics}
    </div>
  </section>

  <section class="live-band" id="live">
    <div class="wrap">
      <div class="live-head"><div><div class="kicker live-dot">Running live</div><h2 style="margin-top:8px">${p.who === 'role' ? `Watch ${esc(SEAT_NAME[p.seat])} right now` : `A morning at ${esc(KIND_NAME[p.kind] || 'a business like yours')}, live`}</h2></div>
        <a class="btn btn-line" href="live.html${p.kind && p.kind !== 'dealership' ? `?kind=${p.kind}` : ''}#${p.seat}">Open the full live demo</a></div>
      ${liveFrame(p.seat, p.kind)}
      <p class="small-note">A made-up business, drivers and customers on a real city map. Times run faster than real life.</p>
    </div>
  </section>

  <section class="section">
    <div class="wrap">
      <div class="reveal"><div class="kicker">How it works</div><h2>${p.who === 'role' ? 'A day in this seat' : 'A day with Turas Lúbtha'}</h2></div>
      <ol class="day-steps reveal">${p.day.map(([h, t]) => `<li><b>${esc(h)}</b><span>${esc(t)}</span></li>`).join('')}</ol>
    </div>
  </section>

  <section class="section night">
    <div class="wrap">
      <div class="reveal"><div class="kicker">What you get</div><h2>Made for ${esc(p.card.toLowerCase().replace(/^your /, 'your '))}.</h2></div>
      <div class="feats feats-3 reveal">${p.feats.map(([h, t]) => `<div class="feat"><h3>${esc(h)}</h3><p>${esc(t)}</p></div>`).join('')}</div>
    </div>
  </section>

  <section class="section faq">
    <div class="wrap">
      <h2 class="reveal">Questions</h2>
      <div class="reveal">${p.faq.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join('')}</div>
    </div>
  </section>

  <section class="section more-who">
    <div class="wrap">
      <div class="kicker">${p.who === 'role' ? 'Everyone else on the shuttle' : 'Other places that use it'}</div>
      <div class="who-grid">${cards(others)}</div>
    </div>
  </section>

  <section class="final">
    <div class="wrap"><div class="box">
      <div><h2>See it with your own vans.</h2><p>A 20-minute demo, or try it free with one van.</p></div>
      <div class="ctas"><a class="btn btn-light" href="demo.html">Book a demo</a><a class="btn btn-line" style="color:#fff;border-color:rgba(255,255,255,.6)" href="live.html${p.kind && p.kind !== 'dealership' ? `?kind=${p.kind}` : ''}#${p.seat}">Open the live demo</a></div>
    </div></div>
  </section>
</main>
${footer()}
<script src="js/site.js"></script>
</body>
</html>
`;
}

// The home page's two card rows (between the markers), the menu on every page, and the sitemap.
function homeCards() {
  const block = `<!-- who:start (built by scripts/site-pages.js) -->
  <section class="live-band" id="live">
    <div class="wrap">
      <div class="live-head"><div><div class="kicker live-dot">Running live</div><h2 style="margin-top:8px">This is a shuttle morning, happening right now.</h2>
        <p class="intro">Vans driving real streets, rides booked from the desk, the phones and the kiosk, a queue that sorts itself. Pick a seat to see it from there.</p></div>
        <a class="btn btn-main" href="live.html">Open the full live demo</a></div>
      ${liveFrame('manager')}
      <div class="seat-links">${PAGES.filter((p) => p.who === 'role').map((p) => `<a href="${p.file}#live">${esc(p.card)}</a>`).join('')}</div>
    </div>
  </section>
  <section class="section who-band" id="who">
    <div class="wrap">
      <div class="reveal"><div class="kicker">Who uses it</div><h2>A screen for everyone on the shuttle.</h2><p class="intro">Pick a seat to see how their day works.</p></div>
      <div class="who-grid reveal">${cards(PAGES.filter((p) => p.who === 'role'))}</div>
      <div class="reveal" id="for" style="margin-top:56px"><div class="kicker">Who it's for</div><h2>Built for any business with a shuttle.</h2></div>
      <div class="who-grid reveal">${cards(PAGES.filter((p) => p.who === 'biz'))}</div>
    </div>
  </section>
  <!-- who:end -->`;
  const f = path.join(SITE, 'index.html'); let s = fs.readFileSync(f, 'utf8');
  if (s.includes('<!-- who:start')) s = s.replace(/<!-- who:start[\s\S]*?<!-- who:end -->/, block);
  else s = s.replace(/(\n\s*<section class="section" id="screens">)/, `\n  ${block}\n$1`);
  fs.writeFileSync(f, s);
}
function menus() {
  for (const f of fs.readdirSync(SITE).filter((x) => x.endsWith('.html'))) {
    const file = path.join(SITE, f); const s = fs.readFileSync(file, 'utf8');
    const t = s.replace(/<nav class="nav" aria-label="Sections">[\s\S]*?<\/nav>/, NAV);
    if (t !== s) fs.writeFileSync(file, t);
  }
}
function sitemap() {
  const fixed = [['', 'weekly', '1.0'], ['live.html', 'monthly', '0.8'], ['demo.html', 'monthly', '0.7']];
  const tail = [['help.html', 'monthly', '0.6'], ['questions.html', 'monthly', '0.6'], ['driver.html', 'monthly', '0.5'], ['privacy.html', 'yearly', '0.2'], ['terms.html', 'yearly', '0.2']];
  const rows = [...fixed, ...PAGES.map((p) => [p.file, 'monthly', p.who === 'biz' ? '0.8' : '0.7']), ...tail];
  // The Spanish pages too (scripts/site-es.js builds them), right after the English list.
  const es = new Set(require('./site-es').PAGES());
  const esRows = rows.filter(([p]) => es.has(p || 'index.html')).map(([p, c, pr]) => [`es/${p}`, c, String(Math.max(0.1, Number(pr) - 0.1).toFixed(1))]);
  rows.push(...esRows);
  fs.writeFileSync(path.join(SITE, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${rows.map(([p, c, pr]) => `  <url><loc>${BASE}${p}</loc><changefreq>${c}</changefreq><priority>${pr}</priority></url>`).join('\n')}
</urlset>
`);
}

if (require.main === module) {
  menus(); homeCards();
  for (const p of PAGES) fs.writeFileSync(path.join(SITE, p.file), page(p));
  require('./site-help').build(); // the how-to guides (site/help.html)
  require('./site-faq').build(); // questions and answers (site/questions.html)
  sitemap();
  // The Spanish website is built from these pages, so it's rebuilt each time too.
  const es = require('./site-es').build();
  require('./site-faq').spanish();
  console.log(`Wrote ${PAGES.length} pages, the home page cards, the menus, the sitemap and ${es.pages.length} Spanish pages.`);
  if (es.missing.length) { console.log(`${es.missing.length} piece(s) of text have no Spanish yet (add them to site/i18n/es.json):`); for (const k of es.missing) console.log(`  ${JSON.stringify(k)}`); }
}
module.exports = { PAGES };
