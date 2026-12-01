import React, { useState } from 'react';
import { Loader2, MapPin } from 'lucide-react';
import toast from 'react-hot-toast';
import { useLanguage } from '@/lib/LanguageContext';
import { useChatShare } from '@/store/chatShare';
import { MESSAGE_TOOL_BUTTON } from '@/components/ui/controlStyles';

/** Ask the phone once, accepting a reading up to a minute old. */
const POSITION_OPTIONS: PositionOptions = { enableHighAccuracy: true, timeout: 20_000, maximumAge: 60_000 };

/**
 * Share where the sender is standing: a farmer showing where in the field the problem is, or an
 * officer showing where to meet. The place waits above the message box like any share; nothing
 * goes until Send.
 */
export const LocationShareButton: React.FC<{ disabled?: boolean }> = ({ disabled }) => {
  const { t } = useLanguage();
  const setPending = useChatShare(s => s.setPending);
  const [reading, setReading] = useState(false);
  const label = t('share_location_button', { defaultValue: 'Share my location' });
  const failed = () => toast.error(t('share_location_failed', { defaultValue: 'Your location could not be read. Turn on location and try again.' }));

  const share = () => {
    if (!('geolocation' in navigator)) {
      failed();
      return;
    }
    setReading(true);
    navigator.geolocation.getCurrentPosition(
      position => {
        setReading(false);
        setPending({
          ref: { kind: 'location', lat: position.coords.latitude, lng: position.coords.longitude, accuracy: Math.round(position.coords.accuracy) },
          title: t('share_title_location', { defaultValue: 'My location' }),
          text: t('share_location_message', { defaultValue: 'Here is where I am now.' }),
          photo: null,
        });
      },
      error => {
        console.warn('The location could not be read:', error.message);
        setReading(false);
        failed();
      },
      POSITION_OPTIONS,
    );
  };

  return (
    <button
      type="button"
      onClick={share}
      disabled={disabled || reading}
      aria-label={label}
      title={label}
      className={MESSAGE_TOOL_BUTTON}
    >
      {reading ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <MapPin className="w-4 h-4" aria-hidden="true" />}
    </button>
  );
};
