import { NavLink } from "react-router-dom";
import { BookIcon, CalendarIcon, GearIcon, HangerIcon } from "./Icons";
import { UnitToggle } from "./WeatherLine";

const NAV = [
  { to: "/week", label: "Week", Icon: CalendarIcon },
  { to: "/lookbook", label: "Lookbook", Icon: BookIcon },
  { to: "/wardrobe", label: "Wardrobe", Icon: HangerIcon },
];

// Wordmark + units on top everywhere; the section tabs sit at the bottom on phones and in the top bar on desktop.
export function Nav() {
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <NavLink to="/week" className="brand serif">Wearabouts</NavLink>
        <nav aria-label="Sections" className="tabs">
          {NAV.map(({ to, label, Icon }) => (
            <NavLink key={to} to={to} className="tab">
              <Icon className="tab-icon" />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>
        <div className="topbar-end">
          <UnitToggle />
          <NavLink to="/settings" className="icon-link" aria-label="Settings" title="Settings">
            <GearIcon size={20} />
          </NavLink>
        </div>
      </div>
    </header>
  );
}
