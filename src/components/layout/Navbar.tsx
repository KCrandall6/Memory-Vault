import { Container, Nav, Navbar as BootstrapNavbar, NavDropdown } from 'react-bootstrap';
import { Link } from 'react-router-dom';
import './Navbar.css';

const Navbar = () => {
  return (
    <header className="app-navbar w-100 m-0 p-0">
      <BootstrapNavbar bg="dark" variant="dark" expand="lg" className="w-100">
        <Container fluid className="app-content-container">
          <BootstrapNavbar.Brand as={Link} to="/">
            <img
              src="./memory-vault-logo.png"
              width="30"
              height="30"
              className="d-inline-block align-top me-2"
              alt="Memory Vault Logo"
            />
            <span className="brand-font">Memory Vault</span>
          </BootstrapNavbar.Brand>
          <BootstrapNavbar.Toggle aria-controls="basic-navbar-nav" />
          <BootstrapNavbar.Collapse id="basic-navbar-nav">
            <Nav className="ms-auto">
              <Nav.Link as={Link} to="/">Home</Nav.Link>
              <Nav.Link as={Link} to="/upload">Upload</Nav.Link>
              <Nav.Link as={Link} to="/search">Search</Nav.Link>
              <NavDropdown title="Browse" id="browse-nav-dropdown" align="end">
                <NavDropdown.Item as={Link} to="/browse/collections">Collections</NavDropdown.Item>
                <NavDropdown.Item as={Link} to="/browse/people">People</NavDropdown.Item>
                <NavDropdown.Item as={Link} to="/browse/tags">Tags</NavDropdown.Item>
                <NavDropdown.Item as={Link} to="/browse/dates">Dates</NavDropdown.Item>
                <NavDropdown.Divider />
                <NavDropdown.Item as={Link} to="/recent-uploads">Recent Uploads</NavDropdown.Item>
              </NavDropdown>
              <NavDropdown title="More" id="more-nav-dropdown" align="end">
                <NavDropdown.Item as={Link} to="/vault-settings">Vault Settings</NavDropdown.Item>
                <NavDropdown.Item as={Link} to="/getting-started">Getting Started</NavDropdown.Item>
              </NavDropdown>
            </Nav>
          </BootstrapNavbar.Collapse>
        </Container>
      </BootstrapNavbar>
    </header>
  );
};

export default Navbar;