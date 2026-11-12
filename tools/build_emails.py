# Builds the JDF email templates and the artifact page that previews them.
# usage: python -I build_emails.py <emails_out_dir> <artifact_out_file> <page_template> <logo_png>
import sys, os, json, re, base64, html as H

OUT, PAGE_OUT, PAGE_TPL, LOGO_SRC = sys.argv[1:5]
os.makedirs(OUT, exist_ok=True)

NAVY, GOLD, INK, MUTE, BG, LINE, CREAM = "#0b1329", "#d97706", "#1e293b", "#5b6577", "#eef1f6", "#e2e8f0", "#fff7ea"
FONT = "Arial, Helvetica, sans-serif"
LOGO = "https://jdf-safety.vercel.app/images/jdf-official-badge.png"
HOTLINE = "(213) 260-0061"
MAIL = "info@lajdf.com"


def row(inner, pad="0 36px", bg="#ffffff", cls="px"):
    return ('<tr><td class="%s" bgcolor="%s" style="background-color:%s;padding:%s;">%s</td></tr>\n'
            % (cls, bg, bg, pad, inner))


def header(kicker="Prepared. Vigilant. United."):
    return (
        '<tr><td bgcolor="%s" style="background-color:%s;padding:22px 36px;" class="px">'
        '<table role="presentation" width="100%%" cellpadding="0" cellspacing="0" border="0"><tr>'
        '<td width="64" valign="middle"><img src="%s" width="56" height="56" alt="JDF Public Safety shield" '
        'style="display:block;border:0;width:56px;height:56px;"></td>'
        '<td valign="middle" style="padding-left:14px;font-family:%s;">'
        '<div style="font-size:17px;line-height:22px;font-weight:bold;letter-spacing:1px;color:#ffffff;">JDF PUBLIC SAFETY</div>'
        '<div style="font-size:11px;line-height:16px;letter-spacing:2px;text-transform:uppercase;color:#f5b041;">%s</div>'
        '</td></tr></table></td></tr>\n'
        '<tr><td bgcolor="%s" height="4" style="background-color:%s;font-size:0;line-height:0;height:4px;">&nbsp;</td></tr>\n'
        % (NAVY, NAVY, LOGO, FONT, kicker, GOLD, GOLD))


def eyebrow(t):
    return row('<div style="font-family:%s;font-size:11px;line-height:16px;letter-spacing:2px;text-transform:uppercase;'
               'font-weight:bold;color:%s;">%s</div>' % (FONT, GOLD, t), pad="32px 36px 0")


def h1(t, top="10px"):
    return row('<h1 style="margin:0;font-family:%s;font-size:28px;line-height:34px;font-weight:bold;color:%s;">%s</h1>'
               % (FONT, NAVY, t), pad="%s 36px 0" % top)


def h2(t):
    return row('<h2 style="margin:0;font-family:%s;font-size:18px;line-height:24px;font-weight:bold;color:%s;">%s</h2>'
               % (FONT, NAVY, t), pad="28px 36px 0")


def p(t, top="14px", size="16px", color=INK):
    return row('<p style="margin:0;font-family:%s;font-size:%s;line-height:26px;color:%s;">%s</p>'
               % (FONT, size, color, t), pad="%s 36px 0" % top)


def small(t, top="10px"):
    return row('<p style="margin:0;font-family:%s;font-size:13px;line-height:20px;color:%s;">%s</p>'
               % (FONT, MUTE, t), pad="%s 36px 0" % top)


def button(label, url, top="24px", dark=False):
    bg, fg = (NAVY, "#ffffff") if dark else (GOLD, NAVY)
    return row(
        '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%%"><tr>'
        '<td align="center" bgcolor="%s" style="background-color:%s;border-radius:6px;">'
        '<a href="%s" style="display:block;padding:15px 20px;font-family:%s;font-size:15px;line-height:20px;'
        'font-weight:bold;letter-spacing:1px;text-transform:uppercase;text-decoration:none;color:%s;">%s</a>'
        '</td></tr></table>' % (bg, bg, url, FONT, fg, label), pad="%s 36px 0" % top)


def stats(items, top="26px"):
    w = 100 // len(items)
    cells = ""
    for i, (num, label) in enumerate(items):
        border = "border-left:1px solid %s;" % LINE if i else ""
        cells += ('<td class="stack" width="%d%%" valign="top" align="center" style="padding:16px 8px;%sfont-family:%s;">'
                  '<div style="font-size:26px;line-height:30px;font-weight:bold;color:%s;">%s</div>'
                  '<div style="padding-top:4px;font-size:12px;line-height:17px;color:%s;">%s</div></td>'
                  % (w, border, FONT, NAVY, num, MUTE, label))
    return row('<table role="presentation" width="100%%" cellpadding="0" cellspacing="0" border="0" '
               'style="border:1px solid %s;border-radius:8px;"><tr>%s</tr></table>' % (LINE, cells),
               pad="%s 36px 0" % top)


def kv(rows, top="22px"):
    out = ""
    for i, r in enumerate(rows):
        k, v = r[0], r[1]
        note = r[2] if len(r) > 2 else ""
        bt = "border-top:1px solid %s;" % LINE if i else ""
        out += ('%s<tr><td width="38%%" valign="top" style="%spadding:11px 14px;font-family:%s;font-size:13px;line-height:20px;'
                'color:%s;">%s</td><td valign="top" style="%spadding:11px 14px;font-family:%s;font-size:15px;line-height:20px;'
                'font-weight:bold;color:%s;">%s</td></tr>\n'
                % (("<!-- %s -->\n" % note) if note else "", bt, FONT, MUTE, k, bt, FONT, NAVY, v))
    return row('<table role="presentation" width="100%%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f8fafc" '
               'style="background-color:#f8fafc;border:1px solid %s;border-radius:8px;">%s</table>' % (LINE, out),
               pad="%s 36px 0" % top)


def funds(rows, note=None, top="14px"):
    out = ""
    for i, (amt, what) in enumerate(rows):
        bt = "border-top:1px solid #f3dfbd;" if i else ""
        out += ('<tr><td width="84" valign="top" style="%spadding:11px 0 11px 16px;font-family:%s;font-size:17px;line-height:22px;'
                'font-weight:bold;color:%s;">%s</td><td valign="top" style="%spadding:11px 16px 11px 10px;font-family:%s;'
                'font-size:14px;line-height:22px;color:%s;">%s</td></tr>' % (bt, FONT, NAVY, amt, bt, FONT, INK, what))
    s = row('<table role="presentation" width="100%%" cellpadding="0" cellspacing="0" border="0" bgcolor="%s" '
            'style="background-color:%s;border-left:4px solid %s;">%s</table>' % (CREAM, CREAM, GOLD, out),
            pad="%s 36px 0" % top)
    if note:
        s += small(note, top="8px")
    return s


def progress(top="26px"):
    return row(
        '<table role="presentation" width="100%%" cellpadding="0" cellspacing="0" border="0">'
        '<tr><td style="font-family:%s;font-size:12px;line-height:18px;letter-spacing:1.5px;text-transform:uppercase;'
        'font-weight:bold;color:%s;padding-bottom:8px;">Phase I capital program</td></tr>'
        '<tr><td><table role="presentation" width="100%%" cellpadding="0" cellspacing="0" border="0" bgcolor="%s" '
        'style="background-color:%s;border-radius:6px;"><tr>'
        '<td width="{{phase1_percent}}%%" bgcolor="%s" height="14" style="background-color:%s;border-radius:6px;'
        'font-size:0;line-height:0;height:14px;">&nbsp;</td><td height="14" style="font-size:0;line-height:0;">&nbsp;</td>'
        '</tr></table></td></tr>'
        '<tr><td style="padding-top:8px;font-family:%s;font-size:14px;line-height:20px;color:%s;">'
        '<strong style="color:%s;">{{phase1_raised}}</strong> raised of the <strong style="color:%s;">$332,050</strong> '
        'needed for vehicles, command, communications and technology.</td></tr></table>'
        % (FONT, MUTE, LINE, LINE, GOLD, GOLD, FONT, INK, NAVY, NAVY), pad="%s 36px 0" % top)


def band(title, sub=None, top="30px"):
    s = ('<div style="font-family:%s;font-size:19px;line-height:27px;font-weight:bold;color:#ffffff;">%s</div>' % (FONT, title))
    if sub:
        s += '<div style="padding-top:8px;font-family:%s;font-size:14px;line-height:22px;color:#cfd8ea;">%s</div>' % (FONT, sub)
    return ('<tr><td style="padding:%s 0 0;" bgcolor="#ffffff"><table role="presentation" width="100%%" cellpadding="0" '
            'cellspacing="0" border="0"><tr><td class="px" bgcolor="%s" style="background-color:%s;padding:26px 36px;">%s</td>'
            '</tr></table></td></tr>\n' % (top, NAVY, NAVY, s))


def alert911(top="0"):
    return ('<tr><td class="px" bgcolor="#b42318" style="background-color:#b42318;padding:16px 36px;font-family:%s;">'
            '<div style="font-size:17px;line-height:24px;font-weight:bold;color:#ffffff;">Emergency or crime in progress? Call 911 first.</div>'
            '<div style="font-size:14px;line-height:22px;color:#ffe3df;">Then call the JDF Public Safety hotline: '
            '<strong style="color:#ffffff;">%s</strong>. Do not wait for a reply to this email.</div></td></tr>\n' % (FONT, HOTLINE))


def bullets(items, top="12px"):
    out = ""
    for t in items:
        out += ('<tr><td width="18" valign="top" style="padding:5px 0;font-family:%s;font-size:16px;line-height:24px;'
                'color:%s;font-weight:bold;">&bull;</td><td valign="top" style="padding:5px 0;font-family:%s;font-size:15px;'
                'line-height:24px;color:%s;">%s</td></tr>' % (FONT, GOLD, FONT, INK, t))
    return row('<table role="presentation" width="100%%" cellpadding="0" cellspacing="0" border="0">%s</table>' % out,
               pad="%s 36px 0" % top)


def placeholder(t, top="22px"):
    return row('<div style="border:2px dashed #b42318;padding:12px 14px;font-family:%s;font-size:13px;line-height:20px;'
               'color:#8a1c12;background-color:#fff5f4;">%s</div>' % (FONT, t), pad="%s 36px 0" % top)


def signature(top="28px"):
    return row(
        '<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>'
        '<td style="border-left:3px solid %s;padding:2px 0 2px 14px;font-family:%s;">'
        '<div style="font-size:15px;line-height:22px;font-weight:bold;color:%s;">{{signer_name}}</div>'
        '<div style="font-size:13px;line-height:20px;color:%s;">{{signer_title}}, JDF Public Safety</div>'
        '<div style="font-size:13px;line-height:20px;color:%s;">Hotline %s</div>'
        '</td></tr></table>' % (GOLD, FONT, NAVY, MUTE, MUTE, HOTLINE), pad="%s 36px 0" % top)


def footer(kind):
    if kind == "marketing":
        why = ('You are receiving this because you subscribed or gave to JDF Public Safety. '
               '<a href="{{unsubscribe_url}}" style="color:#f5b041;text-decoration:underline;">Unsubscribe</a> or '
               '<a href="{{preferences_url}}" style="color:#f5b041;text-decoration:underline;">change what you receive</a>.')
    elif kind == "internal":
        why = "Internal notification. Do not forward outside JDF Public Safety."
    else:
        why = "This is a one-time message about something you did on our website. It is not a marketing email."
    return (
        '<tr><td bgcolor="#ffffff" height="36" style="font-size:0;line-height:0;height:36px;">&nbsp;</td></tr>\n'
        '<tr><td class="px" bgcolor="%s" style="background-color:%s;padding:26px 36px;font-family:%s;font-size:12px;line-height:19px;color:#aab6cf;">'
        '<div style="font-size:13px;font-weight:bold;letter-spacing:1px;color:#ffffff;">JDF PUBLIC SAFETY</div>'
        '<div>Pico-Robertson and Beverlywood, Los Angeles</div>'
        '<div style="padding-top:8px;">Hotline <strong style="color:#ffffff;">%s</strong> &nbsp;|&nbsp; '
        '<a href="mailto:%s" style="color:#f5b041;text-decoration:underline;">%s</a></div>'
        '<div style="padding-top:8px;">911 comes first. JDF coordinates with LAPD and never replaces it.</div>'
        '<div style="padding-top:8px;">{{mailing_address}}</div>'
        '<div style="padding-top:8px;">%s</div>'
        '</td></tr>\n' % (NAVY, NAVY, FONT, HOTLINE, MAIL, MAIL, why))


def shell(subject, preheader, body, kind, kicker="Prepared. Vigilant. United."):
    return (
        '<!DOCTYPE html>\n<html lang="en" xmlns="http://www.w3.org/1999/xhtml">\n<head>\n<meta charset="utf-8">\n'
        '<meta name="viewport" content="width=device-width, initial-scale=1">\n<meta name="x-apple-disable-message-reformatting">\n'
        '<meta name="color-scheme" content="light dark">\n<meta name="supported-color-schemes" content="light dark">\n'
        '<title>%s</title>\n<style>\n'
        'body{margin:0;padding:0;width:100%%;-webkit-text-size-adjust:100%%;-ms-text-size-adjust:100%%;}\n'
        'table{border-collapse:separate;mso-table-lspace:0;mso-table-rspace:0;}\nimg{-ms-interpolation-mode:bicubic;}\n'
        'a{color:#b45309;}\n'
        '@media only screen and (max-width:620px){\n .wrap{width:100%% !important;}\n .px{padding-left:20px !important;padding-right:20px !important;}\n'
        ' .stack{display:block !important;width:100%% !important;border-left:0 !important;border-top:1px solid #e2e8f0;box-sizing:border-box;}\n'
        ' h1{font-size:24px !important;line-height:30px !important;}\n}\n'
        '</style>\n</head>\n<body style="margin:0;padding:0;background-color:%s;">\n'
        '<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">%s'
        '&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;</div>\n'
        '<table role="presentation" width="100%%" cellpadding="0" cellspacing="0" border="0" bgcolor="%s" style="background-color:%s;">'
        '<tr><td align="center" style="padding:24px 12px;">\n'
        '<table role="presentation" class="wrap" width="600" cellpadding="0" cellspacing="0" border="0" '
        'style="width:600px;max-width:600px;background-color:#ffffff;">\n%s%s%s</table>\n'
        '</td></tr></table>\n</body>\n</html>\n'
        % (H.escape(subject), BG, preheader, BG, BG, header(kicker), body, footer(kind)))


HOUR = "$90.50 is about what one deployed patrol hour costs (FY2026)."
T = []


def add(id, name, kind, subject, preheader, fires, body, note="", kicker="Prepared. Vigilant. United."):
    T.append(dict(id=id, name=name, kind=kind, subject=subject, preheader=preheader, fires=fires, note=note,
                  file=id + ".html", html=shell(subject, preheader, body, kind, kicker)))


# 1 ---------------------------------------------------------------- donation receipt
add("donation-receipt", "Donation thank-you and receipt", "transactional",
    "Thank you for your gift to JDF Public Safety",
    "Receipt {{receipt_id}} for {{amount}}. Here is what it helps keep on the street.",
    "Right after a one-time donation succeeds (Square payment webhook).",
    eyebrow("Gift received")
    + h1("Thank you, {{first_name}}.")
    + p("Your gift of <strong>{{amount}}</strong> arrived on {{date}}. It goes to work in Pico-Robertson and Beverlywood: "
        "patrol units on the street, K-9 explosive detection sweeps at synagogues, schools and community venues, and "
        "dispatchers who answer day and night.")
    + p("Nobody in this neighborhood signs a contract or receives an invoice for that protection. The community funds "
        "the work together, and the whole community is covered. You are now part of how that happens.")
    + h2("Your receipt")
    + kv([("Amount", "{{amount}}"), ("Date", "{{date}}"), ("Gift type", "{{frequency}}"),
          ("Payment method", "{{payment_method}}"), ("Receipt ID", "{{receipt_id}}"),
          ("Dedication", "{{dedication}}", "OPTIONAL ROW: remove when dedication is empty"),
          ("Recognition", "{{recognition}}", "Either 'Listed as {{display_name}}' or 'Anonymous, as you asked'")], top="14px")
    + placeholder("[Tax-deductibility statement and EIN: confirm 501(c)(3) status with David before sending]")
    + h2("What a gift like yours supports")
    + stats([("24/7", "armed patrol presence and dispatch"), ("66", "days a year of added Shabbat and holiday coverage"),
             ("89.2%", "of spending goes to program services")], top="14px")
    + funds([("$90.50", "About one deployed patrol hour at FY2026 cost. Your {{amount}} is measured against that hour.")])
    + p("Armed response is provided by a licensed California Private Patrol Operator. JDF coordinates with LAPD on every "
        "criminal matter and never replaces it.", size="14px", color=MUTE)
    + button("See where the work happens", "{{site_url}}")
    + p("Questions about this gift? Reply to this email and a person will answer.", top="20px", size="14px", color=MUTE)
    + signature(),
    note="Tax line is a marked placeholder until David confirms entity name, EIN and status. Dedication row is optional.")

# 2 ---------------------------------------------------------------- monthly welcome
add("monthly-donor-welcome", "Monthly donor welcome", "transactional",
    "Your monthly gift is set up. Thank you, {{first_name}}.",
    "{{amount}} a month, starting {{date}}. Here is what steady support makes possible.",
    "When a recurring gift is created (first successful charge of a Square subscription).",
    eyebrow("Monthly gift started")
    + h1("You just made coverage easier to plan.")
    + p("{{first_name}}, thank you. Your gift of <strong>{{amount}} a month</strong> began on {{date}}.")
    + p("Risk in this neighborhood follows the calendar. JDF adds supplemental units on 52 Shabbat days and 14 High "
        "Holiday and elevated-security days every year. Those days are known months ahead. Monthly gifts are what let "
        "us schedule the units for them in advance.")
    + stats([("52", "Shabbat days with added units"), ("14", "High Holiday and elevated-security days"),
             ("5.2", "patrol units on the street at peak")])
    + h2("Your monthly gift")
    + kv([("Amount", "{{amount}} each month"), ("First gift", "{{date}}"), ("Next gift", "{{next_charge_date}}"),
          ("Payment method", "{{payment_method}}"), ("Receipt ID", "{{receipt_id}}"),
          ("Recognition", "{{recognition}}")], top="14px")
    + h2("What happens next")
    + bullets(["You get a receipt by email each time your gift is processed.",
               "Once a month we send a short safety briefing: coverage numbers, one practical tip, and upcoming training.",
               "You can change the amount, update your card, or cancel at any time. No phone call needed."])
    + button("Manage or cancel your gift", "{{manage_url}}", dark=True)
    + small("[Placeholder link: point {{manage_url}} at the Square subscription page or a manage form once Square access is in place.]")
    + placeholder("[Tax-deductibility statement and EIN: confirm 501(c)(3) status with David before sending]")
    + signature(),
    note="Needs a real manage/cancel destination before launch.")

# 3 ---------------------------------------------------------------- newsletter welcome
add("newsletter-welcome", "Newsletter welcome", "marketing",
    "You're on the list. Here is what JDF does.",
    "One briefing a month, plus notices that affect Pico-Robertson and Beverlywood.",
    "After a visitor confirms their newsletter signup (double opt-in click).",
    eyebrow("Welcome")
    + h1("Good to have you with us, {{first_name}}.")
    + p("You signed up for updates from JDF Public Safety. Here is what to expect: one safety briefing a month, and a "
        "short notice when something affects coverage in Pico-Robertson and Beverlywood, such as holiday deployments or "
        "a training session opening up. No daily email.")
    + h2("Who we are, in four lines")
    + bullets(["JDF is a public safety nonprofit, not a private security company. Nobody signs a contract and nobody gets an invoice.",
               "Patrol units cover the streets from the I-10 Freeway to Olympic Boulevard, between La Cienega and Roxbury, day and night.",
               "Certified K-9 teams sweep synagogues, schools and community venues for explosives.",
               "Dispatchers who know the neighborhood answer the hotline 24/7 and escalate every criminal matter to 911 and LAPD."])
    + band("911 comes first. Then call us.",
           "Save the JDF Public Safety hotline in your phone now: <strong style=\"color:#ffffff;\">" + HOTLINE + "</strong>. "
           "It is answered by dispatchers, any hour.")
    + h2("Three things you can do this week")
    + bullets(["Save the hotline number and share it with the people in your home.",
               "Sign up for a training session: self-defense, awareness, and dedicated sessions for kids and for women.",
               "Tell us about a street, alley or route that worries you. It helps us place coverage."])
    + button("See how we operate", "{{site_url}}")
    + button("Sign up for training", "{{training_url}}", top="12px", dark=True)
    + signature(),
    note="Send only after the confirm click. The confirm request itself is a two-line plain email.")

# 4 ---------------------------------------------------------------- monthly briefing
add("monthly-safety-briefing", "Monthly community safety briefing", "marketing",
    "{{month}} safety briefing: Pico-Robertson and Beverlywood",
    "{{patrol_hours}} patrol hours, {{k9_sweeps}} K-9 sweeps, and what is coming up.",
    "Scheduled broadcast, first week of each month, to confirmed subscribers and donors.",
    eyebrow("{{month}} briefing")
    + h1("This month on the street")
    + p("{{briefing_intro}}")
    + stats([("{{patrol_hours}}", "protective service hours deployed"), ("{{k9_sweeps}}", "K-9 explosive detection sweeps"),
             ("{{hotline_calls}}", "hotline calls answered")])
    + small("Figures for {{month}}, Zone 1. Pulled from dispatch records before each send.")
    + h2("Safety tip: notice the repeat")
    + p("One sighting is nothing. The same person or vehicle at two points on your route, or waiting near a school or "
        "shul with no clear reason, is worth a call. Note the time, the place and a description. Do not confront anyone "
        "and do not post it to a group chat first. Call the hotline at <strong>" + HOTLINE + "</strong> and a dispatcher "
        "will take it from there. If someone is in danger, call 911 first.", top="10px")
    + h2("Upcoming training")
    + kv([("Session", "{{training_title}}"), ("When", "{{training_date}}"), ("Where", "{{training_location}}"),
          ("Who it is for", "{{training_audience}}")], top="14px")
    + p("Training is led by current and former special forces operators. Sessions cover self-defense, awareness and "
        "spotting surveillance early, with dedicated sessions for kids and for women.", size="14px", color=MUTE)
    + button("Reserve a spot", "{{training_url}}", top="18px", dark=True)
    + band("Shabbat and holiday coverage",
           "Supplemental units go out every Shabbat and on High Holiday and elevated-security days, 66 days a year. "
           "{{coverage_note}}")
    + h2("Keep the patrols out there")
    + p("Every hour above came from neighbors giving together. " + HOUR, top="10px")
    + progress(top="18px")
    + button("Give now", "{{donate_url}}")
    + signature(),
    note="All monthly numbers are merge tags. Do not send until dispatch supplies real figures.")

# 5 ---------------------------------------------------------------- campaign appeal
GRID = [("$18", "toward a patrol hour"), ("$36", "toward a patrol hour"), ("$180", "about 2 patrol hours"),
        ("$360", "about 4 patrol hours"), ("$618", "about 7 patrol hours"), ("$1,800", "about 20 patrol hours")]


def give_grid():
    cells, out = "", ""
    for i, (a, w) in enumerate(GRID):
        cells += ('<td class="stack" width="33%%" style="padding:5px;"><table role="presentation" width="100%%" cellpadding="0" '
                  'cellspacing="0" border="0"><tr><td align="center" bgcolor="#ffffff" style="border:2px solid %s;border-radius:6px;">'
                  '<a href="{{donate_url}}?amount=%s" style="display:block;padding:12px 6px;font-family:%s;text-decoration:none;">'
                  '<span style="display:block;font-size:21px;line-height:26px;font-weight:bold;color:%s;">%s</span>'
                  '<span style="display:block;font-size:12px;line-height:17px;color:%s;">%s</span></a></td></tr></table></td>'
                  % (NAVY, a.replace("$", "").replace(",", ""), FONT, NAVY, a, MUTE, w))
        if i % 3 == 2:
            out += "<tr>%s</tr>" % cells
            cells = ""
    return row('<table role="presentation" width="100%%" cellpadding="0" cellspacing="0" border="0">%s</table>' % out,
               pad="14px 31px 0")


add("campaign-sponsor-a-patrol-day", "Campaign appeal: sponsor a day of patrol", "marketing",
    "Sponsor a day of patrol before the High Holidays",
    "14 High Holiday and elevated-security days. Extra units on every one of them.",
    "Scheduled campaign broadcast, three to four weeks before the High Holidays. Reusable for any elevated-security period.",
    eyebrow("High Holiday coverage")
    + h1("Put a patrol on the street for the High Holidays.")
    + button("Give now", "{{donate_url}}", top="20px")
    + p("{{first_name}},", top="26px")
    + p("When the shuls are full, the streets around them are full too. Families walk to services. Children are on the "
        "sidewalk. A guard at one door protects that one building. It does not cover the four blocks between a "
        "synagogue and a family home.")
    + p("JDF Public Safety was built to cover exactly that. On 52 Shabbat days and 14 High Holiday and "
        "elevated-security days each year, we add supplemental units and bring deployment up to 5.2 units at peak. "
        "Certified K-9 teams sweep synagogues, schools and community venues. Dispatchers who know the neighborhood "
        "answer the hotline, and every criminal matter goes straight to 911 and LAPD.")
    + stats([("66", "days a year of added coverage"), ("5.2", "patrol units on the street at peak"),
             ("80", "K-9 explosive detection sweeps completed")])
    + band("A unit outside a synagogue as services begin tells anyone watching that the location is protected, before anything happens.",
           "That presence is paid for by neighbors, not by contracts. 89.2% of spending goes to program services.")
    + h2("Choose your gift")
    + give_grid()
    + row('<table role="presentation" width="100%%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" bgcolor="%s" '
          'style="background-color:%s;border-radius:6px;"><a href="{{donate_url}}?amount=3600" style="display:block;padding:14px 10px;'
          'font-family:%s;text-decoration:none;"><span style="display:block;font-size:21px;line-height:26px;font-weight:bold;color:#ffffff;">'
          '$3,600</span><span style="display:block;font-size:12px;line-height:17px;color:#cfd8ea;">about 40 patrol hours</span></a></td></tr></table>'
          % (NAVY, NAVY, FONT), pad="10px 36px 0")
    + small("Hours are figured at $90.50 per deployed patrol hour (FY2026). [Placeholder: the price of a full sponsored patrol "
            "day and any named levels are pending David's real numbers.]")
    + progress()
    + p("This week we are setting the holiday schedule. Help us fill every shift on it.", top="22px")
    + button("Sponsor a patrol day", "{{donate_url}}")
    + signature(),
    note="Giving levels are chai multiples. Hour equivalents are arithmetic from the $90.50 figure; the 'patrol day' price is a placeholder.")

# 6 ---------------------------------------------------------------- report confirmation
add("report-concern-confirmation", "Report-a-concern confirmation", "transactional",
    "We received your report ({{reference_id}})",
    "If anyone is in danger right now, call 911 first, then (213) 260-0061.",
    "Right after the Report a Concern form saves, when the reporter left an email address.",
    alert911()
    + eyebrow("Report received")
    + h1("We have your report.")
    + p("{{first_name}}, thank you for speaking up. A dispatcher will review what you sent. Here is the record we have on file.")
    + kv([("Reference", "{{reference_id}}"), ("Received", "{{submitted_at}}"), ("Type of concern", "{{category}}"),
          ("Location", "{{location}}"), ("Shared with us as", "{{reporter_visibility}}",
                                        "Either 'Named' or 'Anonymous to the community'")])
    + h2("What happens next")
    + bullets(["A dispatcher who knows the neighborhood reads every report.",
               "Anything criminal is escalated to 911 and LAPD. JDF coordinates with law enforcement and never replaces it.",
               "If we need more detail we will contact you using the information you gave us. We will not share your name publicly.",
               "Patrol units may be directed to the area you described."])
    + h2("Have more to add?")
    + p("Reply to this email and keep the reference number in the subject line. Photos, a plate number, a time and a "
        "direction of travel are all useful. Please do not put yourself at risk to collect them.", top="10px")
    + band("Hotline: " + HOTLINE, "Answered by dispatchers day and night. For an emergency, 911 always comes first.")
    + signature(),
    note="No marketing content and no donate ask in this one, on purpose.")

# 7 ---------------------------------------------------------------- signup confirmation
add("training-signup-confirmation", "Volunteer and training sign-up confirmation", "transactional",
    "You're signed up: {{session_name}}",
    "{{session_date}} at {{session_time}}. Details and what to bring inside.",
    "Right after a training or volunteer form is submitted.",
    eyebrow("{{signup_type}} confirmed")
    + h1("You're in, {{first_name}}.")
    + p("Thank you for stepping forward. A prepared community is harder to threaten, and that starts with people like "
        "you showing up. Here are your details.")
    + kv([("Session", "{{session_name}}"), ("Date", "{{session_date}}"), ("Time", "{{session_time}}"),
          ("Location", "{{session_location}}"), ("Spots reserved", "{{party_size}}"), ("Confirmation", "{{reference_id}}")])
    + small("For everyone's safety, please do not post the session location publicly.")
    + h2("Before you come")
    + bullets(["Wear comfortable clothes and closed shoes you can move in. Bring water.",
               "Arrive 10 minutes early with a photo ID for check-in.",
               "Tell us ahead of time about an injury or anything else the instructors should know. Just reply to this email.",
               "For kids' sessions, a parent or guardian stays on site."])
    + button("Add to calendar", "{{calendar_url}}")
    + h2("What JDF training covers")
    + p("Training is led by current and former special forces operators, for community members and JDF personnel alike.", top="10px")
    + bullets(["<strong>Self-defense.</strong> Practical skills to protect yourself and your family.",
               "<strong>Awareness.</strong> Spotting surveillance and threats early.",
               "<strong>Martial arts.</strong> Including programs for kids and for women.",
               "<strong>Firearms.</strong> Responsible handling and safety training.",
               "<strong>Kids and women.</strong> Dedicated sessions built around each group."])
    + p("Can't make it? <a href=\"{{cancel_url}}\" style=\"color:#b45309;\">Release your spot</a> so a neighbor can take it.",
        top="18px", size="14px", color=MUTE)
    + signature(),
    note="'What to bring' lines are sensible defaults. Confirm with whoever runs the sessions.")

# 8 ---------------------------------------------------------------- internal notification
add("internal-staff-notification", "Internal staff notification", "internal",
    "[JDF] New {{event_type}}: {{summary}}",
    "{{event_type}} from {{contact_name}} at {{submitted_at}}.",
    "On every new donation, report or signup. Goes to the staff inbox, never to the public.",
    row('<div style="font-family:%s;font-size:12px;line-height:18px;letter-spacing:2px;text-transform:uppercase;font-weight:bold;'
        'color:%s;">New {{event_type}}</div><div style="padding-top:6px;font-family:%s;font-size:22px;line-height:28px;'
        'font-weight:bold;color:%s;">{{summary}}</div>' % (FONT, GOLD, FONT, NAVY), pad="26px 36px 0")
    + row('<div style="border-left:4px solid #b42318;background-color:#fff5f4;padding:10px 14px;font-family:%s;font-size:14px;'
          'line-height:21px;color:#8a1c12;"><strong>Reports only:</strong> if this describes a crime in progress or an immediate '
          'threat, call 911 and notify dispatch now. Do not handle it by email.</div>' % FONT, pad="16px 36px 0")
    + h2("Who")
    + kv([("Name", "{{contact_name}}"), ("Email", "{{contact_email}}"), ("Phone", "{{contact_phone}}"),
          ("SMS consent", "{{sms_consent}}"), ("Wants to stay anonymous", "{{anonymous}}")], top="10px")
    + h2("What")
    + kv([("Type", "{{event_type}}"), ("Received", "{{submitted_at}}"), ("Amount", "{{amount}}", "DONATION ROWS"),
          ("Frequency", "{{frequency}}"), ("Dedication", "{{dedication}}"), ("Receipt ID", "{{receipt_id}}"),
          ("Report category", "{{category}}", "REPORT ROWS"), ("Location", "{{location}}"), ("Details", "{{details}}"),
          ("Session", "{{session_name}}", "SIGNUP ROWS"), ("Source page", "{{source_page}}")], top="10px")
    + button("Open the record", "{{admin_url}}", dark=True)
    + small("Rows that do not apply to this event type are dropped by the sender code. Reply to this email to reach the person directly; "
            "reply-to is set to their address when they gave one."),
    note="One template for all three event types; the code drops rows that do not apply.", kicker="Staff notification")

# 9 ---------------------------------------------------------------- year-end / lapsed
add("year-end-impact", "Lapsed donor and year-end impact note", "marketing",
    "What your support did this year",
    "A short report from the street, and one ask before the year closes.",
    "Scheduled: early December to all past donors. Also sent automatically 11 months after a donor's last gift.",
    eyebrow("{{year}} in review")
    + h1("{{first_name}}, here is what you helped keep running.")
    + p("Your last gift to JDF Public Safety was on {{last_gift_date}}. We wanted you to see what the community did with "
        "its support since then.")
    + stats([("{{year_patrol_hours}}", "protective service hours deployed"), ("{{year_k9_sweeps}}", "K-9 explosive detection sweeps"),
             ("{{year_added_days}}", "Shabbat and holiday days with added units")])
    + small("{{year}} figures from dispatch records.")
    + p("Behind those numbers are ordinary days. Children walking to school. Families shopping for groceries. Neighbors "
        "commuting to work. The job is to be present on the streets in between, before anything happens, so those days "
        "stay ordinary.")
    + h2("What comes next")
    + bullets(["Keeping K-9 explosive detection teams working without interruption.",
               "Continuing the bicycle ambassador program and funding its gear.",
               "Extra lighting in alleys where people have been attacked.",
               "Portable barricades that can be set up quickly to protect crowds and events."])
    + progress()
    + band("89.2% of spending goes to program services.",
           "JDF is debt-free by plan. Each dollar traces to an hour of coverage, and about $90.50 puts a patrol on the street for one hour.")
    + p("If you are able, please renew your gift before December 31. If a monthly gift is easier, that helps us plan "
        "further ahead.", top="24px")
    + button("Renew your gift", "{{donate_url}}")
    + button("Make it monthly", "{{donate_url}}?frequency=monthly", top="12px", dark=True)
    + placeholder("[Tax-deductibility statement and EIN: confirm 501(c)(3) status with David before sending]")
    + signature(),
    note="Yearly numbers are merge tags. Roadmap items are from the deck's capability roadmap.")

# ------------------------------------------------------------------ write files
for t in T:
    assert "—" not in t["html"] and "–" not in t["html"], t["id"]
    with open(os.path.join(OUT, t["file"]), "w", encoding="utf-8", newline="\n") as f:
        f.write(t["html"])
    t["tags"] = sorted(set(re.findall(r"\{\{(\w+)\}\}", t["html"] + t["subject"] + t["preheader"])))
    t["bytes"] = len(t["html"].encode("utf-8"))
    print("%-42s %6d bytes  %2d tags" % (t["file"], t["bytes"], len(t["tags"])))

import fitz
pm = fitz.Pixmap(LOGO_SRC)
pm.shrink(2)
logo_uri = "data:image/png;base64," + base64.b64encode(pm.tobytes("png")).decode()

SAMPLE = {
    "first_name": "Sarah", "amount": "$180.00", "date": "November 10, 2026", "receipt_id": "JDF-2026-000123",
    "frequency": "One-time", "payment_method": "Visa ending 4242", "dedication": "In honor of our grandparents",
    "recognition": "Anonymous, as you asked", "display_name": "Sarah L.", "next_charge_date": "December 10, 2026",
    "signer_name": "The JDF Public Safety team", "signer_title": "Pico-Robertson and Beverlywood",
    "mailing_address": "[Mailing address: required by CAN-SPAM, needed from David]",
    "phase1_percent": "50", "month": "November", "year": "2026", "reference_id": "RPT-2026-0457",
    "submitted_at": "Nov 10, 2026, 9:42 PM", "category": "Suspicious vehicle", "location": "Pico Blvd near Robertson",
    "reporter_visibility": "Named", "signup_type": "Training", "session_name": "Self-defense for women, level 1",
    "session_date": "Sunday, December 6", "session_time": "10:00 AM", "session_location": "[Location sent to confirmed participants]",
    "party_size": "1", "event_type": "donation", "summary": "$180.00 one-time gift", "contact_name": "Sarah L.",
    "contact_email": "sarah@example.com", "contact_phone": "(310) 555-0100", "sms_consent": "No", "anonymous": "Yes",
    "source_page": "/donate", "details": "n/a", "last_gift_date": "December 14, 2025",
    "training_title": "Situational awareness workshop", "training_date": "Sunday, December 6, 10:00 AM",
    "training_location": "[Location sent to confirmed participants]", "training_audience": "Adults, all levels",
}

page = open(PAGE_TPL, encoding="utf-8").read()
data = json.dumps(dict(templates=[{k: t[k] for k in ("id", "name", "kind", "subject", "preheader", "fires", "note", "file", "html", "tags", "bytes")} for t in T],
                       sample=SAMPLE, logoUrl=LOGO, logoData=logo_uri), ensure_ascii=False).replace("</", "<\\/")
page = page.replace("/*__DATA__*/", data)
assert "—" not in page
with open(PAGE_OUT, "w", encoding="utf-8", newline="\n") as f:
    f.write(page)
print("page bytes", len(page.encode("utf-8")), "logo uri", len(logo_uri))
