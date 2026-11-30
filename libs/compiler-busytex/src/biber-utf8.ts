// A Perl module loaded into Biber (biber.wasm of texlyre-busytex 1.4.1) before
// Biber itself, through `-I` and `-M` on its command line.
//
// The build's XML::LibXML (2.0134 on libxml2 2.9.14) was compiled without
// HAVE_UTF8, so every string it returns is UTF-8 bytes without Perl's UTF-8
// flag: `\x{308}` comes back as the two characters "\xCC\x88". Biber reads two
// things through it: its LaTeX macro table (Biber/LaTeX/recode_data.xml) and
// the .bcf control file. So `{\"u}` in a .bib decoded to "u\xCC\x88", which
// Unicode normalisation cannot compose and the UTF-8 output layer encoded a
// second time (C3 8C C2 88 in the .bbl): pdfLaTeX stopped with "Unicode
// character ^^c2^^88 (U+0088) not set up", sorting and alphabetic labels were
// wrong. Non-ASCII text in the .bcf (a source map's value) broke the same way.
//
// The module wraps XML::LibXML's accessors that return document text, names or
// attribute values and marks valid UTF-8 results as characters, as a normal
// XML::LibXML build does. Strings that already carry the flag, ASCII strings and
// invalid UTF-8 are left as they are. Biber's own code is not touched.

/** Folder in Biber's file system that holds the module; outside the project. */
export const BIBER_PERL_DIR = '/opt/openleaf-perl';
export const BIBER_PERL_MODULE = 'OpenleafXmlUtf8';

export const BIBER_UTF8_MODULE = String.raw`package OpenleafXmlUtf8;
use strict;
use warnings;
use XML::LibXML;
use XML::LibXML::Literal;

sub _chars {
  for (@_) { utf8::decode($_) if defined && !ref && !utf8::is_utf8($_) }
}

my %wrap = (
  'XML::LibXML::Node' => [qw(textContent to_literal string_value nodeValue getData getValue nodeName getName
                             localName getLocalName localname prefix getPrefix namespaceURI getNamespaceURI)],
  'XML::LibXML::Element' => [qw(_getAttribute _getAttributeNS tagName)],
  'XML::LibXML::Attr' => [qw(value getValue name)],
  'XML::LibXML::Text' => [qw(data substringData)],
  'XML::LibXML::Namespace' => [qw(declaredURI declaredPrefix href value nodeValue getData getValue
                                  name nodeName getName localname getLocalName prefix getPrefix getNamespaceURI)],
);
no strict 'refs';
no warnings 'redefine';
for my $pkg (keys %wrap) {
  for my $name (@{ $wrap{$pkg} }) {
    next unless defined &{"$pkg\::$name"};
    my $orig = \&{"$pkg\::$name"};
    *{"$pkg\::$name"} = sub {
      if (wantarray) { my @r = $orig->(@_); _chars(@r); return @r }
      my $r = $orig->(@_); _chars($r); return $r;
    };
  }
}
# XPath string results (findvalue, find) arrive as literals.
my $literal = \&XML::LibXML::Literal::new;
*XML::LibXML::Literal::new = sub { my ($class, @rest) = @_; _chars(@rest); $literal->($class, @rest) };

1;
`;

/** Perl options that load the module; they go before the biber script on the command line. */
export const BIBER_PERL_ARGS = [`-I${BIBER_PERL_DIR}`, `-M${BIBER_PERL_MODULE}`];
