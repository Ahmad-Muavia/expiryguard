import Dashboard from '../components/Dashboard.jsx';

export default function Home({ products, navigate }) {
  return <Dashboard products={products} navigate={navigate} />;
}
