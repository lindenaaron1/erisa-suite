import { Link } from 'react-router-dom';
import { Card, Illustration } from '../ui';
import { useTitle } from '../lib/hooks';

export function NotFound() {
  useTitle('Page not found');
  return <Card><h1 className="es-hidden">Page not found</h1><Illustration picture="none" title="There is no page at this address" action={<p className="es-gap-top"><Link to="/">Go to Home</Link></p>}>Check the address, or choose a page at the left.</Illustration></Card>;
}
